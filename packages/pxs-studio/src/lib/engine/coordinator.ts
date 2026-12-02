/**
 * The coordinator — orchestrates a full image generation: route → dispatch → stream.
 *
 * This is the thin conductor that ties the brain (routing.ts) to the executors
 * (adapters). It does NOT generate; it decides the fan-out, dispatches each routed
 * model through its provider adapter, and emits a single unified event stream the
 * chat layer renders as an A2UI gallery. Cost is accumulated and hard-capped.
 *
 * Importing this module also registers all provider adapters (via ./adapters).
 */

import './adapters';
import { getModel } from './model-registry';
import { referenceCapacity } from './reference-planning';
import { describeModelUse, inputsFrom, planForModel, shortLabel } from './reference-choices';
import { getExecutor } from './executor';
import { selectModels } from '../agents/model-agent';
import { type RoutingRequest, type RoutingDecision } from './routing';
import { fitReferencesToAspect } from './reference-fit';
import type { GenImage } from './executor';
import { authFailureHint } from '../env-drift';

/** A tile in the coordinated gallery — one image + which model made it. */
export interface GalleryTile {
  modelId: string;
  modelLabel: string;
  image: GenImage;
}

/** Events the coordinator streams while curating + running the workflow. */
export type CoordEvent =
  | { type: 'routed'; decision: RoutingDecision; models: { modelId: string; label: string; n: number; why?: string }[]; dropped: { modelId: string; label: string; reason: string }[] }
  | { type: 'model_start'; modelId: string; modelLabel: string; n: number }
  | { type: 'tile'; tile: GalleryTile; totalSoFar: number }
  /** One model's adapter stream settled cleanly — its per-model lifecycle record (delivered + wall ms). */
  | { type: 'model_done'; modelId: string; delivered: number; ms: number }
  | { type: 'model_error'; modelId: string; reason: string; detail?: string }
  /** A gentle, non-blocking heads-up (best-effort specialist): we delivered less than the ask
   *  (a model capped the batch, one failed, budget trimmed). Never an error — the run still succeeds. */
  | { type: 'notice'; message: string }
  | { type: 'done'; tiles: GalleryTile[]; costUsd: number }
  | { type: 'error'; message: string };

/** A reference that is one of our own stored files, as a data URL; anything else unchanged. */
async function resolveOwnMedia(ref: string): Promise<string> {
  const m = /^\/api\/media\/([^?#]+)/.exec(ref);
  if (!m) return ref;
  try {
    const { readMedia } = await import('../db/media-store');
    const stored = await readMedia(m[1]!);
    return stored ? `data:${stored.contentType};base64,${stored.bytes.toString('base64')}` : ref;
  } catch {
    return ref;
  }
}

/** A hard ceiling so a runaway fan-out can never overspend on one request. */
const DEFAULT_MAX_COST_USD = 2.0;

export interface CoordinateOptions {
  maxCostUsd?: number;
}

/**
 * Run a full image generation for a routing request, yielding events as the
 * workflow unfolds. Never throws — failures surface as `model_error` / `error`.
 */

/** Turn a Gate-1 drop into a user-facing "skipped: <why>" — ONLY for reasons that explain why a model
 *  the user might expect isn't in the fan (references too many, no key, no edit path, over budget).
 *  Preview / aspect / bare capability drops are noise and are omitted. */
function dropDetail(d: { modelId: string; reason: string; detail?: string }, refCount: number): { modelId: string; label: string; reason: string } | null {
  const m = getModel(d.modelId);
  const label = m?.label ?? d.modelId;
  const cap = m?.maxReferenceImages ?? 1;
  switch (d.reason) {
    case 'ref_capacity': return { modelId: d.modelId, label, reason: `holds ${cap} reference${cap === 1 ? '' : 's'}, you attached ${refCount}` };
    case 'unavailable':
    case 'ref_skipped':
    case 'ref_unusable': return { modelId: d.modelId, label, reason: d.detail ?? `can't use any of these ${refCount} references` };
    case 'no_key': return { modelId: d.modelId, label, reason: 'no API key configured' };
    case 'no_edit': return { modelId: d.modelId, label, reason: 'no edit / reference path' };
    case 'over_budget': return { modelId: d.modelId, label, reason: 'over the render budget' };
    // The content ceiling carries its own sentence — which axis and what the model allows — because
    // "content_policy" alone tells the user nothing about what to change or which model to pick.
    case 'content_policy':
      return { modelId: d.modelId, label, reason: d.detail ?? 'does not permit this content' };
    default: return null;
  }
}

export async function* coordinateImage(
  req: RoutingRequest,
  opts: CoordinateOptions = {}
): AsyncIterable<CoordEvent> {
  const maxCost = opts.maxCostUsd ?? DEFAULT_MAX_COST_USD;

  // READ THE REFERENCES before anything is routed — what each one is decides which models can use it
  // and which channel it goes in. Cached by content, so the builder's live panel already paid for this.
  if (req.references && req.references.length > 0 && !req.referenceReads) {
    try {
      const { readReferences } = await import('./reference-understanding');
      req = { ...req, referenceReads: await readReferences(req.references) };
    } catch {
      /* unread references are still sent as general references */
    }
  }

  // Ask the MODEL AGENT for the model(s) + fan-out (it restricts to configured providers + ranks).
  let decision: RoutingDecision | null;
  try {
    decision = await selectModels(req);
  } catch (err) {
    yield { type: 'error', message: err instanceof Error ? err.message : 'Model selection failed' };
    return;
  }
  if (!decision) {
    yield { type: 'error', message: 'No configured image provider can satisfy this request.' };
    return;
  }
  const refCount = req.references?.length ?? 0;
  yield {
    type: 'routed',
    decision,
    // Carry each pick's "why" (the selection rationale) so the UI can teach trust in the ranking.
    models: decision.fanout.map((r) => ({
      modelId: r.modelId,
      label: getModel(r.modelId)?.label ?? r.modelId,
      n: r.n,
      why: r.rationale || undefined,
    })),
    // Account for the benched models too — the user picked N, this explains any shortfall (e.g. Flux
    // holds 1 reference but you sent 3). Sorted best-first, capped so it never floods the panel.
    dropped: decision.dropped
      .map((d) => dropDetail(d, refCount))
      .filter((x): x is { modelId: string; label: string; reason: string } => x != null)
      .sort((a, b) => (getModel(b.modelId)?.tier ?? 0) - (getModel(a.modelId)?.tier ?? 0))
      .slice(0, 4),
  };

  // Guard the whole fan-out against the ceiling up front — on the WORST-CASE (high) estimate,
  // so a fan-out whose max could blow the cap never starts.
  if (decision.estCostUsd[1] > maxCost) {
    yield { type: 'error', message: `Estimated cost up to $${decision.estCostUsd[1]} exceeds the $${maxCost.toFixed(2)} remaining budget.` };
    return;
  }

  const tiles: GalleryTile[] = [];
  let costUsd = 0;

  // The SAME model records the router judged with. Gate 1 reads the live (researched) catalog; planning
  // references against the static seed instead let the two disagree about what a model accepts.
  const live = await (async () => {
    try {
      const [{ getLiveCatalog }, { getDb }] = await Promise.all([import('../agents/live-catalog'), import('../db')]);
      return new Map((await getLiveCatalog(await getDb())).map((m) => [m.id, m]));
    } catch {
      return new Map<string, ReturnType<typeof getModel>>();
    }
  })();

  // ASPECT-FIT the references ONCE (the GenAI trick): letterbox each reference onto the render's aspect
  // so a portrait ref conditions a 16:9 render instead of being warped/cloned. Shared by every fan-out
  // model. No aspect / no refs → unchanged. Failure returns the originals (never blocks a render).
  // OUR OWN MEDIA → DATA URLS, once, before anything else. An @-mentioned asset is a relative
  // /api/media path: the server cannot fetch() it and no provider can reach it, so every adapter that
  // forwarded a URL (xAI, Replicate, fal) or fetched one (Gemini, the aspect fit) silently lost it.
  const ownRefs = req.references ? await Promise.all(req.references.map(resolveOwnMedia)) : undefined;
  const fittedRefs = await fitReferencesToAspect(ownRefs, req.aspectRatio);

  // Dispatch ALL routed models in PARALLEL — the fan-out is the whole point (you see every model's take
  // at once, the "multi-grid loading" surface), so a model must never wait behind another. Each model's
  // adapter still streams its own tiles; we MERGE those streams into one event queue, interleaving tiles
  // as they land regardless of which model finished first. The up-front worst-case guard above already
  // blocks an over-budget fan from starting, so cost here just accumulates for the final `done`.
  const queue: CoordEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (ev: CoordEvent) => {
    queue.push(ev);
    if (wake) { wake(); wake = null; }
  };

  const runModel = async (routed: RoutingDecision['fanout'][number]): Promise<void> => {
    const model = live.get(routed.modelId) ?? getModel(routed.modelId);
    if (!model) return;
    const executor = getExecutor(model.provider);
    if (!executor || !executor.isConfigured()) {
      push({ type: 'model_error', modelId: routed.modelId, reason: 'no_key', detail: authFailureHint(getModel(routed.modelId)?.envKey) });
      return;
    }
    push({ type: 'model_start', modelId: model.id, modelLabel: model.label, n: routed.n });
    // PLAN the references onto THIS model's real input channels (graceful specialist: fill its
    // actual slots up to their documented caps, fall back to a compatible channel rather than bench,
    // and surface every compromise + usage fact BEFORE spending). See reference-planning.ts.
    const allRefs = fittedRefs ?? [];
    // The SAME per-model plan the builder's panel showed (planForModel), including the user's answers.
    const inputs = inputsFrom(allRefs, req.referenceRoles, req.referenceReads);
    const mp = planForModel(model, inputs, req.referenceChoices?.[model.id]);
    const plan = mp.plan;
    // ONE plain line per model that couldn't use everything — the same words the builder panel showed.
    // (The planner's per-image "no dedicated character channel — sending it as …" notes were channel
    // jargon repeated once per photo; the panel explains each model before the render instead.)
    const view = describeModelUse(model, inputs, req.referenceChoices?.[model.id]);
    if (allRefs.length > 0 && view.tone !== 'good') push({ type: 'notice', message: `${shortLabel(model)}: ${view.headline}.` });
    const modelRefs = plan.planned.map((p) => p.url);
    // Carry the SLOT ASSIGNMENT to the adapter, not just the urls. This is the whole point of the
    // typed-slot research: which channel each image goes into is what makes a reference do its job.
    const slotted = plan.planned.map((p) => ({
      url: p.url,
      param: p.param,
      role: p.slotRole,
      ...(typeof p.index === 'number' && req.referenceReads?.[p.index]?.name ? { name: req.referenceReads[p.index]!.name } : {}),
    }));
    // Per-model lifecycle record: wall time + delivered count → a terminal model_done / model_error,
    // so the UI can show each model's true state (still cooking vs settled vs failed) — never inferred.
    const t0 = Date.now();
    let delivered = 0;
    let failed = false;
    try {
      for await (const ev of executor.generate({ modelId: model.id, prompt: req.intent, n: routed.n, aspectRatio: req.aspectRatio, needs: req.needs, references: modelRefs.length > 0 ? modelRefs : undefined, slotted: slotted.length > 0 ? slotted : undefined })) {
        if (ev.type === 'tile') {
          const tile: GalleryTile = { modelId: model.id, modelLabel: model.label, image: ev.image };
          tiles.push(tile);
          delivered += 1;
          push({ type: 'tile', tile, totalSoFar: tiles.length });
        } else if (ev.type === 'done') {
          costUsd = Number((costUsd + ev.costUsd).toFixed(3));
        } else if (ev.type === 'error') {
          failed = true;
          // An auth failure is indistinguishable, from inside this process, between a WRONG key and
          // a STALE one — the provider rejects both. From outside it is trivial: read the file and
          // compare. Three days were lost to that distinction once.
          const hint = ev.reason === 'no_key' ? authFailureHint(model.envKey) : undefined;
          // The provider says this model id is no longer served → retire it now (reversible: the next
          // refresh that sees it again un-retires it) and say so plainly, instead of failing every render.
          let gone: string | undefined;
          try {
            const { MODEL_GONE, retireOnProviderEvidence } = await import('../agents/model-maintenance');
            if (ev.detail && MODEL_GONE.test(ev.detail)) {
              gone = `${shortLabel(model)} has been retired by ${model.provider === 'openai' ? 'OpenAI' : 'its provider'} — it's been removed from the model list. Pick another model.`;
              const { getDb } = await import('../db');
              await retireOnProviderEvidence(await getDb(), model.id, model.provider, Date.now());
            }
          } catch {
            /* retiring is housekeeping — the error below still reports */
          }
          push({ type: 'model_error', modelId: model.id, reason: ev.reason, detail: hint ?? gone ?? ev.detail });
        }
      }
    } catch (err) {
      failed = true;
      push({ type: 'model_error', modelId: model.id, reason: err instanceof Error ? err.message : 'adapter crashed' });
    }
    // A model that delivered tiles before erroring still ends 'failed' — partial output is honest,
    // but the terminal state names the failure (the tiles it did land remain in the gallery).
    if (!failed) push({ type: 'model_done', modelId: model.id, delivered, ms: Date.now() - t0 });
  };

  let running = decision.fanout.length;
  for (const routed of decision.fanout) {
    void runModel(routed).finally(() => {
      running -= 1;
      if (wake) { wake(); wake = null; }
    });
  }

  // Drain the merged queue, yielding events as they arrive until every model has settled.
  while (running > 0 || queue.length > 0) {
    if (queue.length === 0) {
      await new Promise<void>((resolve) => { wake = resolve; });
      continue;
    }
    yield queue.shift()!;
  }

  if (tiles.length === 0) {
    yield { type: 'error', message: 'No images were produced.' };
    return;
  }
  // Graceful specialist: if we delivered fewer than the ask (a model capped its batch, one failed,
  // or the cost ceiling trimmed the run), surface ONE gentle notice — never an error, the run stands.
  const want = decision.fanout.reduce((s, r) => s + r.n, 0) || Math.max(1, req.count);
  if (tiles.length < want) {
    yield { type: 'notice', message: `Rendered ${tiles.length} of ${want} — best effort (a model capped this batch or came up short).` };
  }
  yield { type: 'done', tiles, costUsd };
}
