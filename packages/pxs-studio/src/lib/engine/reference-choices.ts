/**
 * REFERENCE CHOICES — what each model will do with the references you attached, decided ONCE.
 *
 * The user should never have to know that Ideogram keeps one likeness, that Recraft keeps none, or
 * that Grok stops at three. They attach photos; the system reads what each one is (a person, a pet,
 * an object, a style sample — reference-understanding.ts) and this module works out, per model:
 *   • which references it will actually use, and why any are left out;
 *   • whether there is a REAL decision to make (which face Ideogram keeps; use Recraft for the look
 *     only or leave it out) — and if so, the sensible default.
 *
 * The builder's A2UI panel is generated from `describeModelUse` (the form fields exist only where a
 * decision exists), and the render uses `planForModel` — the same function, the same defaults — so
 * what the panel shows is exactly what gets sent. Pure + deterministic → unit-tested.
 */

import type { ImageModel, SlotRole } from './model-registry';
import { acceptsRole, planReferences, type ReferencePlan } from './reference-planning';

/** What a reference IS, as read from the image itself. */
export type ReferenceKind = 'person' | 'animal' | 'object' | 'place' | 'style';

export interface ReferenceRead {
  kind: ReferenceKind;
  /** A short plain description of what is visible — "woman with shoulder-length auburn hair". */
  name: string;
}

/** The job a reference of each kind does. People and pets are likenesses to keep; a style sample is a look. */
export function roleForKind(kind: ReferenceKind | undefined): SlotRole {
  switch (kind) {
    case 'person':
    case 'animal':
      return 'character';
    case 'object':
      return 'object';
    case 'style':
      return 'style';
    default:
      return 'general';
  }
}

/** The user's answer for ONE model, from the generated form. Absent → the default. */
export interface ModelReferenceChoice {
  /** Indices (into the attached list) to send, in order. Only meaningful where a `pick` decision exists. */
  use?: number[];
  /** For a model that cannot keep a likeness: 'style' = use the references for the look only; 'skip' = leave the model out. */
  mode?: 'style' | 'skip';
}

export interface ReferenceInput {
  url: string;
  /** An explicit role (legacy tagging / API callers). 'general' or absent → derived from the read. */
  role?: string;
  read?: ReferenceRead | null;
}

export type ModelPlanMode = 'normal' | 'style' | 'skip';

export interface ModelPlan {
  plan: ReferencePlan;
  mode: ModelPlanMode;
  /** Attached-list index of each planned reference, aligned with `plan.planned`. */
  usedIndices: number[];
  /** Every attached index this model will NOT receive, with the reason in plain words. */
  dropped: { index: number; why: string }[];
  /** The indices a `pick` decision may choose among, and how many it may choose. Absent → nothing to pick. */
  pick?: { options: number[]; max: number; scope: 'likeness' | 'all' };
  /** True when the model can't keep any likeness but CAN take a style reference (Recraft) — the mode question applies. */
  styleOnly: boolean;
}

/** Priority when a model can't take them all: likenesses first, then objects, then the rest, style last. */
const PRIORITY: Record<string, number> = { character: 0, subject: 1, object: 2, sketch: 3, general: 4, style: 5, mask: 9 };

const effectiveRole = (r: ReferenceInput): SlotRole => {
  const explicit = r.role as SlotRole | undefined;
  if (explicit && explicit !== 'general') return explicit;
  return r.read ? roleForKind(r.read.kind) : 'general';
};

/** Indices ordered by priority, stable on attach order. */
const byPriority = (refs: ReferenceInput[]): number[] =>
  refs
    .map((r, i) => ({ i, p: PRIORITY[effectiveRole(r)] ?? 4 }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.i);

const runPlan = (model: ImageModel, refs: ReferenceInput[], indices: number[], asStyle: boolean) =>
  planReferences(
    model,
    indices.map((i) => ({ url: refs[i].url, role: asStyle ? 'style' : effectiveRole(refs[i]), index: i })),
  );

/**
 * The ONE plan for a model: the same answer the panel shows and the render sends.
 */
export function planForModel(model: ImageModel, refs: ReferenceInput[], choice?: ModelReferenceChoice): ModelPlan {
  const ordered = byPriority(refs);
  const full = runPlan(model, refs, ordered, false);
  const styleOnly = full.planned.length === 0 && refs.length > 0 && acceptsRole(model, 'style');

  if (choice?.mode === 'skip') {
    const empty: ReferencePlan = { modelId: model.id, planned: [], dropped: [], notices: [], capacity: full.capacity };
    return { plan: empty, mode: 'skip', usedIndices: [], dropped: refs.map((_, index) => ({ index, why: 'You left this model out' })), styleOnly };
  }

  // Can't keep any likeness, but takes a look reference → use them for the look (the default), unless skipped.
  if (styleOnly) {
    const plan = runPlan(model, refs, ordered, true);
    return finish(model, refs, plan, 'style', styleOnly, undefined);
  }

  // A PICK exists only where the model really can't take everything it could use. Two shapes:
  //  • LIKENESS-limited (Ideogram: one character slot, plus a separate style slot) → choose WHO; the
  //    other references still go in their own channels automatically.
  //  • POOL-limited (Grok: 3 images in one pool) → choose WHICH, across everything usable.
  const isLikeness = (i: number) => effectiveRole(refs[i]) === 'character';
  const usable = ordered.filter((i) => acceptsRole(model, effectiveRole(refs[i])));
  const likenesses = usable.filter(isLikeness);
  const likenessUsed = full.planned.filter((p) => typeof p.index === 'number' && isLikeness(p.index)).length;
  const otherUsable = usable.length - likenesses.length;
  const otherUsed = full.planned.length - likenessUsed;
  let pick: ModelPlan['pick'];
  if (likenessUsed > 0 && likenessUsed < likenesses.length && otherUsed === otherUsable) {
    // The ONLY shortfall is likenesses → ask who.
    pick = { options: likenesses, max: likenessUsed, scope: 'likeness' };
  } else if (full.planned.length > 0 && full.planned.length < usable.length) {
    pick = { options: usable, max: full.planned.length, scope: 'all' };
  }

  if (pick && choice?.use && choice.use.length > 0) {
    const chosen = Array.from(new Set(choice.use.filter((i) => pick!.options.includes(i)))).slice(0, pick.max);
    if (chosen.length > 0) {
      // Likeness pick: the chosen people/pets first, then every non-likeness reference in priority order.
      const indices = pick.scope === 'likeness' ? [...chosen, ...ordered.filter((i) => !isLikeness(i))] : chosen;
      const plan = runPlan(model, refs, indices, false);
      return finish(model, refs, plan, 'normal', styleOnly, pick);
    }
  }
  return finish(model, refs, full, 'normal', styleOnly, pick);
}

function finish(
  model: ImageModel,
  refs: ReferenceInput[],
  plan: ReferencePlan,
  mode: ModelPlanMode,
  styleOnly: boolean,
  pick: ModelPlan['pick'],
): ModelPlan {
  const usedIndices = plan.planned.map((p) => p.index ?? -1);
  const used = new Set(usedIndices);
  const reasonFor = new Map<number, string>();
  for (const d of plan.dropped) if (typeof d.index === 'number') reasonFor.set(d.index, d.reason);
  const dropped = refs
    .map((_, index) => index)
    .filter((i) => !used.has(i))
    .map((index) => ({
      index,
      why: pick?.options.includes(index)
        ? `Not chosen — ${shortLabel(model)} takes ${pick.max}`
        : (reasonFor.get(index) ?? `${shortLabel(model)} has no way to use it`),
    }));
  return { plan, mode, usedIndices, dropped, pick, styleOnly };
}

export const shortLabel = (m: { label: string }) => m.label.split('(')[0].trim();

// ── The generated form (A2UI) ──────────────────────────────────────────────────────────────────────

export type ReferenceDecision =
  | { kind: 'pick'; prompt: string; options: number[]; max: number; selected: number[] }
  | { kind: 'mode'; prompt: string; options: { id: 'style' | 'skip'; label: string; detail: string }[]; selected: 'style' | 'skip' };

/** One model's row in the panel. Every word is derived from the plan — no per-model copy tables. */
export interface ModelReferenceView {
  modelId: string;
  label: string;
  used: number[];
  dropped: { index: number; why: string }[];
  /** The one line that says what this model will do. */
  headline: string;
  /** A field exists only where there is a real decision. */
  decision?: ReferenceDecision;
  /** 'good' = uses everything; 'partial' = some left out; 'off' = none used / left out. */
  tone: 'good' | 'partial' | 'off';
}

  /** " + the style reference" / " + 2 more references" — what else rides along with the kept likenesses. */
function extrasOf(refs: ReferenceInput[], others: number[]): string {
    if (others.length === 0) return '';
    const allStyle = others.every((i) => effectiveRole(refs[i]) === 'style');
    if (allStyle) return others.length === 1 ? ' + the style reference' : ` + ${others.length} style references`;
    return ` + ${others.length} more reference${others.length === 1 ? '' : 's'}`;
  }

export function describeModelUse(model: ImageModel, refs: ReferenceInput[], choice?: ModelReferenceChoice): ModelReferenceView {
  const mp = planForModel(model, refs, choice);
  const name = shortLabel(model);
  const n = refs.length;
  const likenesses = mp.usedIndices.filter((i) => effectiveRole(refs[i]) === 'character').length;
  const base = { modelId: model.id, label: model.label, used: mp.usedIndices, dropped: mp.dropped };

  if (mp.styleOnly) {
    const hasLikeness = refs.some((r) => effectiveRole(r) === 'character');
    const decision: ReferenceDecision = {
      kind: 'mode',
      prompt: hasLikeness ? `${name} can't keep a person's or pet's likeness.` : `${name} can't reproduce these exactly.`,
      options: [
        {
          id: 'style',
          label: 'Use for the look only',
          detail: `Your references set its colors and style; ${hasLikeness ? 'faces' : 'the subjects'} will not match.`,
        },
        { id: 'skip', label: `Leave ${name} out`, detail: 'Render with the other models only.' },
      ],
      selected: mp.mode === 'skip' ? 'skip' : 'style',
    };
    return mp.mode === 'skip'
      ? { ...base, headline: 'Left out of this render', decision, tone: 'off' }
      : { ...base, headline: `Uses your references for the look only`, decision, tone: 'partial' };
  }

  if (mp.usedIndices.length === 0) {
    return { ...base, headline: "Doesn't take reference images — works from your prompt alone", tone: 'off' };
  }

  const decision: ReferenceDecision | undefined = mp.pick
    ? {
        kind: 'pick',
        prompt:
          mp.pick.scope === 'likeness'
            ? mp.pick.max === 1
              ? `${name} keeps one likeness. Choose who.`
              : `${name} keeps ${mp.pick.max} likenesses. Choose who.`
            : `${name} takes ${mp.pick.max} of these. Choose which.`,
        options: mp.pick.options,
        max: mp.pick.max,
        selected: mp.usedIndices.filter((i) => mp.pick!.options.includes(i)),
      }
    : undefined;

  if (mp.usedIndices.length === n) {
    return { ...base, headline: likenesses > 1 ? `Uses all ${n} · keeps each likeness` : n === 1 ? 'Uses your reference' : `Uses all ${n}`, tone: 'good' };
  }
  const anyLikeness = refs.some((r) => effectiveRole(r) === 'character');
  const extras = (others: number[]) => extrasOf(refs, others);
  const headline =
    anyLikeness && likenesses === 0
      ? `Uses ${mp.usedIndices.length} of ${n} — can't keep a likeness`
      : mp.pick?.scope === 'likeness'
        ? `Keeps ${likenesses === 1 ? 'one likeness' : `${likenesses} likenesses`}${extras(mp.usedIndices.filter((i) => effectiveRole(refs[i]) !== 'character'))} — the rest come from your prompt`
        : `Uses ${mp.usedIndices.length} of ${n}`;
  return { ...base, headline, decision, tone: 'partial' };
}

/** Zip the request's parallel arrays into inputs. */
export function inputsFrom(
  urls: string[] | undefined,
  roles?: (string | undefined)[],
  reads?: (ReferenceRead | null | undefined)[],
): ReferenceInput[] {
  return (urls ?? []).map((url, i) => ({ url, role: roles?.[i], read: reads?.[i] ?? null }));
}
