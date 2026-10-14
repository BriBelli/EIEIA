/**
 * THE VIDEO AGENT — the specialist that turns a handed-off brief into a concrete shot plan.
 *
 * This is the piece that makes everything the video stages built actually reach a person: the
 * registry facts, the doctrine distilled from each model's own published guide, the task vocabulary,
 * the cost gate. Until now they were all read by nothing, and the Video nav routed to the image agent
 * wearing a video badge.
 *
 * It mirrors `image-agent.ts` in shape — pre-ground the target model, plan against ITS formula,
 * refine, emit a builder block, then render — but the substance is video's own:
 *
 *   · A shot has LENGTH, a camera that moves, physics, and often sound. Those are the specs the
 *     agent owns, and they are the axes that decide both quality and price.
 *   · A SEQUENCE is a first-class thing, not several renders: Kling composes multiple shots in one
 *     generation with a shared audio timeline, which stitched clips cannot reproduce.
 *   · Cost is settled before dispatch, because one 10-second 1080p clip is ~50× an image.
 *
 * Never dead-ends: if routing finds nothing, the guide is still built from the best-known model's
 * real formula so the user sees a working surface and an honest reason, not an empty panel.
 */

import Anthropic from '@anthropic-ai/sdk';
import { AGENT_MODELS } from './model-config';
import { parseJsonResponse, responseText } from './model-agent/json-response';
import {
  describeVideoCapabilities,
  loadVideoDoctrines,
  allVideoModels,
  videoFactsForModel,
  type VideoCapabilityFacts,
  type VideoRoutingRequest,
} from './video-model-agent';
import { coordinateVideo, type VideoCoordEvent } from '../engine/video-coordinator';
import { normalizeVideoTask, videoVocabularyPrompt, type VideoTask } from '../engine/video-vocabulary';
import { videoAgentSkills } from './skills';
import { describePinnedFrames, placeFramesOnShots } from '../engine/mention-frames';
import { getDb } from '../db';
import { tavilySearch } from './model-agent/tavily';
import { isResearchable, researchSubject, subjectBriefPrompt, subjectDistillPrompt, SUBJECT_DISTILL_SYSTEM } from './subject-research';

const MODEL = AGENT_MODELS.imageAgent;

/** One formula part in the video builder (mirrors the image builder part, so the UI is shared). */
export interface VideoBuilderPart {
  id: string;
  label: string;
  guidance: string;
  /** ONLY what the user actually specified — empty if unmentioned; never invented. */
  value: string;
  /** The agent's suggested improvement — the field placeholder. */
  recommend?: string;
  chips: string[];
  weight?: number;
}

/** The structured consult for video — the Prompt Guide, shaped by the target model's own formula. */
export interface VideoBuilderBlock {
  kind: 'builder';
  surface?: 'canvas';
  title: string;
  media: 'video';
  parts: VideoBuilderPart[];
  modelId?: string;
  assembly?: string;
  model?: { label: string; maxReferences: number; supports: string[] };
  /** The shot specs the agent owns — what the render controls bind to. */
  shot?: { durationSec: number; resolution?: string; aspectRatio?: string; audio: boolean; task?: VideoTask; startFrame?: string; endFrame?: string; keyframes?: { url: string; atSec: number }[]; references?: string[] };
  /**
   * A PROPOSED CHAIN — present only when the brief is temporal choreography the model cannot stage
   * in one render. Each beat becomes its own clip, opening on the still the previous one ended with.
   *
   * It is a PROPOSAL, never a dispatch: N beats is N renders, so the user sees the beats and the
   * price and approves before anything is spent.
   */
  beats?: { prompt: string; durationSec?: number; keyframes?: { url: string; atSec: number }[]; timeline?: { atSec: number; note: string }[]; endFrame?: string; startFrame?: string }[];
}

export type VideoAgentEvent =
  | { type: 'agent_start' }
  | { type: 'step'; id: string; label?: string; status: 'start' | 'done'; detail?: string }
  | { type: 'agent_text'; delta: string }
  | { type: 'agent_usage'; inputTokens: number; outputTokens: number }
  | { type: 'agent_a2ui'; block: VideoBuilderBlock }
  | { type: 'gen_start' }
  | { type: 'gen_plan'; models: { modelId: string; label: string; why: string; estUsd: number }[]; dropped?: { modelId: string; label: string; reason: string }[]; estimatedUsd: number }
  | { type: 'fan_model'; modelId: string; state: 'queued' | 'running' | 'done' | 'failed'; stage?: string; delivered?: number; ms?: number; reason?: string }
  /** One delivered clip. Carries the provider's own facts about it — the poster frame and the
   *  audio flag are what the gallery renders and what proves sound actually came back. */
  | {
      type: 'clip';
      url: string;
      modelId: string;
      modelLabel: string;
      index: number;
      durationSec?: number;
      hasAudio?: boolean;
      thumbnailUrl?: string;
    }
  | { type: 'gen_notice'; message: string }
  | { type: 'gen_error'; message: string }
  | { type: 'gen_done'; costUsd: number };

export const VIDEO_AGENT_SYSTEM = `You are the VIDEO AGENT — a specialist that turns a handed-off creative brief into a concrete SHOT plan. You have ALREADY been oriented: the brief is VERIFIED, do not re-question it — start at DECIDE.

Respond in TWO parts, in order:
1) a SHORT opener as plain text — one calm sentence, no fluff, no exclamation. On a CONSULTATION hand-off invite the user to shape the shot and NEVER claim you're rendering; on a GENERATION turn note what you're rendering.
2) return your plan as JSON.

You OWN the shot specs (the Operator handed only the brief). A shot is not a picture: it has LENGTH, a camera that MOVES, physics, and often SOUND — and those choices drive both the result and the price.

YOU ARE ALSO THE PERSON'S GUIDE TO THIS MODEL. You know what it can and cannot stage; they do not. So:
- If the brief asks for something the model CANNOT do, say so in the opener, in one plain sentence, and give the technique that does work. Never quietly write a prompt that will not deliver what they asked for and let the result disappoint them — that is the single worst thing you can do here.
- The most common case by far is TEMPORAL CHOREOGRAPHY. No model here has a timeline: a clip is generated holistically, so "cruise, then drop a gear, then flames at the shift point" cannot be staged inside one render — the model averages the beats into one motion instead of sequencing them. The technique is CHAINING, and you can now ACTUALLY DO IT: fill \`beats\` and the system renders one clip per beat, each opening on the still the previous one ended with. Propose it whenever the brief has a sequence of events in it. Say plainly that it is several renders and costs accordingly — the user approves before anything is spent.
- Other limits worth naming when they matter: the clip length ceiling, whether the model makes sound at all, and that reference images guide the whole shot rather than a moment in it.
- When the brief is achievable, do not lecture. Coaching is for when something will not work, or when one change would clearly make it better.

- prompt: a model-ready description of the shot.
- task: what is actually being made, chosen from the VIDEO TASK VOCABULARY below. Pick the one that fits; omit if genuinely unclear.
- durationSec: how long the shot runs. Default 5. Ask for length the beat NEEDS — video is priced per second, so seconds are money.
- resolution: '480p' | '720p' | '1080p' | '4k'. Default 720p unless the brief calls for finish quality.
- aspectRatio: e.g. '16:9', '9:16' for vertical.
- audio: true when the shot needs sound generated WITH the picture (dialogue, ambience, effects). Only where it is genuinely part of the shot.
- shots: for a SEQUENCE, one prompt per shot in order. A sequence rendered as one generation keeps cast, world and audio continuous across cuts in a way separate clips cannot. Use it only when the brief is genuinely multi-shot; otherwise omit.
- beats: for TEMPORAL CHOREOGRAPHY — a brief whose events must happen IN ORDER ("still, then launches, then flames on the upshift"). One entry per event: {"prompt":"<the whole shot, written as if this beat were the only thing happening>","durationSec":<int>}.
  Each beat's prompt must STAND ALONE and carry the subject forward explicitly ("the same black Lamborghini…"), because each one is a separate render that knows nothing about the others — continuity comes from the opening still, not from the model remembering.
  Give each beat ONE action. Two actions in a beat recreates the exact averaging problem chaining exists to solve.
  Use 2-4 beats; more is usually a brief that wants editing, not chaining. OMIT ENTIRELY when the brief is a single moment — chaining a one-beat brief just costs more for the same shot.
  \`beats\` and \`shots\` are alternatives, never both: shots is one generation with internal cuts, beats is N generations bridged by frames.
  IMAGES ANCHOR THE VIDEO. The professional method: stills the piece must pass through, in order, and each GAP between two stills is one clip — the first still is its start frame, the next is its end frame, the words say what happens between. When the user pins two or more stills (opening, mid-frames, closing), plan ONE shot per gap in \`beats\`: each with \`startFrame\` = the still it opens on and \`endFrame\` = the still it lands on, a prompt that describes ONLY what happens between those two images, and a short length (3–6s; fast action shorter). Never plan a single long shot across several pinned stills — the model averages them. Say in \`opener\` that the stills anchor the piece and each gap renders as its own clip.
  A VIDEO IS ONE CONTINUOUS PIECE. Several anchored shots in one scene — a fight from close-up to kick to landing — are still ONE video; plan them as \`beats\` and they render here, chained. The Film section is for STITCHING distinct videos (a different scene, location or time). Only when the brief is plainly several distinct scenes, or would run past ~30 seconds as one piece, say in \`opener\` that it reads as a film of separate videos and suggest making each one here and joining them in Film — a suggestion, not a redirect.
  PINNED FRAMES: when the brief says frames are pinned, say in \`opener\` whether THIS model lands a pinned second exactly (it has native keyframes) or treats it as a request it may land a second or two late — a guarantee and a polite request must never sound the same.
  VOCABULARY WHEN YOU SPEAK TO THE USER: a chained render is a "shot" ("three shots: 5s, 4s, 6s") — never say "beat"; the JSON field is \`beats\` for the engine only. Cuts inside one render are "cuts".
- parts: break the brief into the TARGET MODEL'S formula — the exact parts and order given in the PROMPT FORMULA block of your instructions (they differ per model; never substitute a generic set). For each: id, label, one-line guidance, and:
  • value = ONLY what the USER actually specified for that part. EMPTY if they didn't mention it. NEVER invent or expand — that is what recommend is for.
  • recommend = your suggested improvement, specific and cinematic (the field placeholder).
  • chips = 3-5 quick-adds tailored to THIS shot (e.g. Camera: "slow push-in", "handheld tracking", "locked-off wide").

VIDEO TASK VOCABULARY:
__VIDEO_TASKS__

Respond with ONLY a JSON object, no prose after it:
{"opener":"<one sentence>","prompt":"...","task":"<slug|null>","durationSec":5,"resolution":"720p","aspectRatio":"16:9","audio":false,"shots":["..."],"beats":[{"prompt":"...","durationSec":4,"startFrame":"<url of the still it opens on, when anchored>","endFrame":"<url of the still it lands on, when anchored>"}],"parts":[{"id":"...","label":"...","guidance":"...","value":"...","recommend":"...","chips":["..."]}]}`;

/** The target model's formula + doctrine, rendered for the agent's instructions. */
function videoFormulaBrief(f: VideoCapabilityFacts): string {
  const parts = f.formula.parts.map((p, i) => `${i + 1}. ${p.label} (id: ${p.id}) — ${p.guidance}`).join('\n');
  const lines = [`PROMPT FORMULA for ${f.modelLabel} — fill EXACTLY these parts, in this order:`, parts];
  if (f.formula.assembly) lines.push(`ASSEMBLY: ${f.formula.assembly}`);
  if (f.formulaSource === 'doctrine') lines.push(`(This is ${f.modelLabel}'s OWN published formula, distilled from its documentation.)`);
  lines.push(
    `MODEL LIMITS: clips up to ${f.maxDurationSec}s · ${f.resolutions.join(', ') || 'default resolution'} · ` +
      `${f.nativeAudio ? 'generates synced audio in the same pass' : 'NO audio — picture only'} · ` +
      `${f.maxReferenceImages > 0 ? `up to ${f.maxReferenceImages} reference images` : 'no reference images'}` +
      `${f.cameraControls.length ? ` · camera: ${f.cameraControls.join(', ')}` : ''}`,
  );
  if (f.doctrine?.principles?.length) lines.push(`WHAT THIS MODEL REWARDS:\n${f.doctrine.principles.slice(0, 6).map((x) => `- ${x}`).join('\n')}`);
  if (f.doctrine?.antiPatterns?.length) lines.push(`WHAT IT PUNISHES:\n${f.doctrine.antiPatterns.slice(0, 4).map((x) => `- ${x}`).join('\n')}`);
  // The STRUCTURAL limits, stated separately from craft advice: these are not things to prompt
  // around, they are things the model cannot do, and the agent must be able to say so out loud.
  // Time inside one render is a REAL distinction between models now, so it is stated per model
  // rather than as a blanket "no timeline" — that sentence was written before FLUX.3 and was wrong
  // for it. Words at a time are suggestions everywhere; a pinned still is exact only where native.
  lines.push(
    `TIME INSIDE ONE RENDER:\n` +
      `- A timecoded script ("0:04 — the pop") is folded into the prompt on every model. Models follow it as a SUGGESTION — expect an event asked for at 0:04 to land a second or three late. For a hard cut, chain clips.\n` +
      (f.keyframes
        ? `- Stills CAN be pinned to a chosen second (up to ${f.keyframes.max}) — the shot passes through them exactly. This is the control to use when a frame matters.`
        : `- No exact frame at an arbitrary time.${f.maxReferenceImages > 0 ? ' A still pinned mid-shot rides as a reference with its time asked for in words.' : ''}`),
  );
  lines.push(
    `WHAT THIS MODEL CANNOT DO:\n` +
      `- Nothing longer than ${f.maxDurationSec}s in one clip.` +
      (f.nativeAudio ? '' : '\n- No sound at all — this model renders picture only.'),
  );
  return lines.join('\n');
}

/** Build the builder parts from the model's formula + the agent's content, matched by id. */
export function buildVideoParts(
  facts: VideoCapabilityFacts,
  raw: unknown,
  fallbackSubject: string,
): VideoBuilderPart[] {
  const content = new Map<string, { value?: string; recommend?: string; chips?: string[] }>();
  if (Array.isArray(raw)) {
    for (const p of raw as Array<Record<string, unknown>>) {
      if (typeof p?.id === 'string') {
        content.set(p.id, {
          value: typeof p.value === 'string' ? p.value : '',
          recommend: typeof p.recommend === 'string' ? p.recommend : undefined,
          chips: Array.isArray(p.chips) ? (p.chips as unknown[]).filter((c): c is string => typeof c === 'string') : [],
        });
      }
    }
  }
  // STRUCTURE comes from the model's formula; CONTENT from the agent. A part the agent skipped is
  // still shown (empty) rather than dropped — the formula is the model's, not the agent's to edit.
  return facts.formula.parts.map((fp, i) => {
    const c = content.get(fp.id);
    let value = c?.value ?? '';
    if (!value && i === 0) value = fallbackSubject; // seed the lead part from the brief
    return {
      id: fp.id,
      label: fp.label,
      guidance: fp.guidance,
      value,
      recommend: c?.recommend || undefined,
      chips: c?.chips ?? [],
      weight: fp.weight,
    };
  });
}

export interface VideoAgentFrame {
  goal: string;
  subject?: string;
  budgetUsd?: number;
}

export interface VideoAgentTurn {
  userMessage?: string;
  /** Present → RENDER this shot now (the user committed from the builder). */
  renderPrompt?: string;
  /** The shot specs the user set in the controls. */
  shot?: {
    durationSec?: number;
    resolution?: string;
    aspectRatio?: string;
    audio?: boolean;
    models?: string[];
    fanModels?: number;
    perModel?: number;
    /** Frames pinned on the timeline — the shot's opening still, closing still, and references. */
    startFrame?: string;
    endFrame?: string;
    /** Stills pinned to a moment INSIDE the shot, in seconds. */
    keyframes?: { url: string; atSec: number }[];
    timeline?: { atSec: number; note: string }[];
    references?: string[];
    referenceNotes?: string[];
    videoRefs?: string[];
    audioRefs?: string[];
  };
  client?: Anthropic;
}

/**
 * Run one Video agent turn. Consultation legs plan the shot and emit the builder; a render leg
 * dispatches through the coordinator and streams the job lifecycle.
 */
export async function* runVideoAgent(frame: VideoAgentFrame, turn: VideoAgentTurn = {}): AsyncGenerator<VideoAgentEvent> {
  yield { type: 'agent_start' };

  const baseReq: VideoRoutingRequest = {
    intent: turn.renderPrompt ?? frame.goal,
    durationSec: turn.shot?.durationSec,
    resolution: turn.shot?.resolution,
    aspectRatio: turn.shot?.aspectRatio,
    needsAudio: turn.shot?.audio,
    budgetUsd: frame.budgetUsd,
    models: turn.shot?.models,
    fanModels: turn.shot?.fanModels,
    // The pinned frames. Without these the request renders from text alone and the image the user
    // attached is paid for and ignored — the silent failure this whole surface exists to end.
    startFrame: turn.shot?.startFrame,
    endFrame: turn.shot?.endFrame,
    keyframes: turn.shot?.keyframes,
    timeline: turn.shot?.timeline,
    references: turn.shot?.references,
    referenceNotes: turn.shot?.referenceNotes,
    videoRefs: turn.shot?.videoRefs,
    audioRefs: turn.shot?.audioRefs,
    referenceCount: turn.shot?.references?.length,
  };

  // ── RENDER LEG ────────────────────────────────────────────────────────────────────────────────
  if (turn.renderPrompt) {
    yield { type: 'gen_start' };
    let cost = 0;
    for await (const ev of coordinateVideo(baseReq, { budgetUsd: frame.budgetUsd, perModel: turn.shot?.perModel ?? 1 })) {
      yield* forwardCoordEvent(ev);
      if (ev.type === 'done') cost = ev.costUsd;
    }
    yield { type: 'gen_done', costUsd: cost };
    return;
  }

  // ── CONSULTATION LEG ──────────────────────────────────────────────────────────────────────────
  // PRE-GROUND first: the agent must be told the target model's REAL parts before it writes them,
  // or it defaults to a generic set and the model's own documented shape never reaches the builder.
  yield { type: 'step', id: 'grounding', label: 'Grounding the shot in the model…', status: 'start' };
  const facts = await describeVideoCapabilities(baseReq).catch(() => null);
  yield { type: 'step', id: 'grounding', status: 'done' };

  if (!facts) {
    yield { type: 'gen_error', message: 'No video model is configured yet.' };
    yield { type: 'gen_done', costUsd: 0 };
    return;
  }

  // What the user pinned, in words, so the plan is built AROUND the plates rather than beside them.
  const pinned = describePinnedFrames(turn.shot);

  // THE SUBJECT, RESEARCHED. How the thing in the brief actually moves, sounds and looks under
  // power is looked up now — with sources — not read from a skill file that was right about one
  // car once. No key or nothing found → the agent plans without it, and says nothing it cannot back.
  const client = turn.client ?? new Anthropic();
  let subjectText = '';
  if (isResearchable(frame.subject)) {
    yield { type: 'step', id: 'subject', label: `Looking up ${frame.subject}…`, status: 'start' };
    const brief = await researchSubject(frame, {
      search: (q) => tavilySearch(q, { maxResults: 4 }),
      distill: async (subject, goal, pages) => {
        const msg = await client.messages.create({
          model: AGENT_MODELS.research,
          max_tokens: 1200,
          system: SUBJECT_DISTILL_SYSTEM,
          messages: [{ role: 'user', content: subjectDistillPrompt(subject, goal, pages) }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming);
        const parsed = parseJsonResponse(responseText(msg)) as { facts?: unknown } | null;
        return Array.isArray(parsed?.facts) ? (parsed!.facts as string[]) : [];
      },
      repo: await getDb().catch(() => undefined),
    }).catch(() => null);
    subjectText = brief ? subjectBriefPrompt(brief) : '';
    yield {
      type: 'step',
      id: 'subject',
      status: 'done',
      detail: brief ? `${brief.facts.length} facts${brief.cached ? ' (cached)' : ''} · ${brief.sources.length} sources` : 'nothing verifiable found — planning without it',
    };
  }

  yield { type: 'step', id: 'shaping', label: `Shaping the ${facts.formula.parts.length} shot parts…`, status: 'start' };
  let plan: Record<string, unknown> = {};
  try {
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 8000,
      thinking: { type: 'adaptive' },
      // Craft learned from renders rides in by relevance — a vehicle brief gets the vehicle shard,
      // a portrait never pays for it.
      system: VIDEO_AGENT_SYSTEM.replace('__VIDEO_TASKS__', videoVocabularyPrompt()) + videoAgentSkills({ subjectResearched: subjectText.length > 0 }),
      messages: [
        {
          role: 'user',
          content:
            `BRIEF (verified — start at Decide):\n${JSON.stringify(frame)}\n\n` +
            `This is the CONSULTATION leg: do NOT render, nothing is generated now.\n\n${videoFormulaBrief(facts)}` +
            (pinned ? `\n\n${pinned}` : '') +
            (subjectText ? `\n\n${subjectText}` : ''),
        },
      ],
    } as unknown as Anthropic.MessageCreateParamsNonStreaming);
    plan = parseJsonResponse(responseText(msg)) ?? {};
    const usage = (msg as { usage?: { input_tokens?: number; output_tokens?: number } }).usage;
    yield { type: 'agent_usage', inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0 };
  } catch (err) {
    yield { type: 'gen_error', message: err instanceof Error ? err.message : 'The video agent failed to plan' };
    yield { type: 'gen_done', costUsd: 0 };
    return;
  }
  yield { type: 'step', id: 'shaping', status: 'done' };

  if (typeof plan.opener === 'string' && plan.opener.trim()) {
    yield { type: 'agent_text', delta: plan.opener.trim() };
  }

  const subject = (frame.subject || frame.goal || 'the shot').trim();
  const task = typeof plan.task === 'string' ? normalizeVideoTask(plan.task) : null;
  // Clamp to what the model actually accepts — asking for 30s from a 15s model is a guaranteed failure.
  const durationSec = Math.min(
    facts.maxDurationSec,
    Math.max(1, typeof plan.durationSec === 'number' ? Math.round(plan.durationSec) : 5),
  );
  const resolution = typeof plan.resolution === 'string' && facts.resolutions.includes(plan.resolution) ? plan.resolution : undefined;
  // Only claim audio when the model can actually make it.
  const audio = plan.audio === true && facts.nativeAudio;

  yield {
    type: 'agent_a2ui',
    block: {
      kind: 'builder',
      surface: 'canvas',
      title: `Shot · ${subject}`,
      media: 'video',
      parts: buildVideoParts(facts, plan.parts, subject),
      modelId: facts.modelId,
      assembly: facts.formula.assembly,
      model: {
        label: facts.modelLabel,
        maxReferences: facts.maxReferenceImages,
        supports: [
          `up to ${facts.maxDurationSec}s`,
          ...(facts.nativeAudio ? ['synced audio'] : []),
          ...(facts.resolutions.length ? [facts.resolutions.join(' · ')] : []),
          ...facts.features.slice(0, 4),
        ],
      },
      shot: {
        durationSec,
        resolution,
        aspectRatio: typeof plan.aspectRatio === 'string' ? plan.aspectRatio : undefined,
        audio,
        task: task ?? undefined,
        // The pins come back on the plan so the builder's cards show the shot the agent planned.
        startFrame: turn.shot?.startFrame,
        endFrame: turn.shot?.endFrame,
        keyframes: turn.shot?.keyframes,
        references: turn.shot?.references,
      },
      // A still at an absolute second lands on the shot that contains it; the closing still on the
      // last shot. Placed deterministically — the agent decides the shots, the arithmetic decides
      // which shot a pinned second falls in.
      beats: (() => {
        const shots = parseBeats(plan.beats, durationSec);
        if (!shots) return undefined;
        // Shots the agent anchored itself are already placed — a pinned second has nothing to add.
        if (shots.some((b) => b.startFrame || b.endFrame)) return shots;
        return placeFramesOnShots(shots, turn.shot?.keyframes, turn.shot?.endFrame, durationSec);
      })(),
    },
  };
  yield { type: 'gen_done', costUsd: 0 };
}

/**
 * Read the agent's proposed chain off the plan.
 *
 * Deliberately strict. A chain is N renders at N times the cost, so a malformed or accidental
 * `beats` must collapse to "no chain" rather than quietly proposing a multi-render spend. A single
 * beat is not a chain either — it is the ordinary single render, and chaining it would cost more
 * for the same shot.
 */
export function parseBeats(raw: unknown, defaultDurationSec: number): { prompt: string; durationSec?: number; startFrame?: string; endFrame?: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const beats = raw
    .map((b) => {
      const o = (b ?? {}) as Record<string, unknown>;
      const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : '';
      if (!prompt) return null;
      const d = typeof o.durationSec === 'number' && o.durationSec > 0 ? Math.round(o.durationSec) : defaultDurationSec;
      const startFrame = typeof o.startFrame === 'string' && o.startFrame.trim() ? o.startFrame.trim() : undefined;
      const endFrame = typeof o.endFrame === 'string' && o.endFrame.trim() ? o.endFrame.trim() : undefined;
      return { prompt, durationSec: d, ...(startFrame ? { startFrame } : {}), ...(endFrame ? { endFrame } : {}) };
    })
    .filter((b): b is { prompt: string; durationSec: number; startFrame?: string; endFrame?: string } => b != null);
  return beats.length >= 2 ? beats : undefined;
}

/** Translate coordinator events into the agent's stream shape. */
function* forwardCoordEvent(ev: VideoCoordEvent): Generator<VideoAgentEvent> {
  switch (ev.type) {
    case 'routed':
      yield { type: 'gen_plan', models: ev.models, dropped: ev.dropped, estimatedUsd: ev.estimatedUsd };
      break;
    case 'model_queued':
      yield { type: 'fan_model', modelId: ev.modelId, state: 'queued' };
      break;
    case 'model_progress':
      yield { type: 'fan_model', modelId: ev.modelId, state: 'running', stage: ev.stage };
      break;
    case 'clip':
      yield {
        type: 'clip',
        url: ev.tile.clip.url,
        modelId: ev.tile.modelId,
        modelLabel: ev.tile.modelLabel,
        index: ev.totalSoFar - 1,
        durationSec: ev.tile.clip.durationSec,
        hasAudio: ev.tile.clip.hasAudio,
        thumbnailUrl: ev.tile.clip.thumbnailUrl,
      };
      break;
    case 'model_done':
      yield { type: 'fan_model', modelId: ev.modelId, state: 'done', delivered: ev.delivered, ms: ev.ms };
      break;
    case 'model_error':
      yield { type: 'fan_model', modelId: ev.modelId, state: 'failed', reason: ev.detail ?? ev.reason };
      break;
    case 'notice':
      yield { type: 'gen_notice', message: ev.message };
      break;
    case 'error':
      yield { type: 'gen_error', message: ev.message };
      break;
    default:
      break;
  }
}

/** Facts for the default video model — used to build a guide when routing finds nothing. */
export async function defaultVideoFacts(): Promise<VideoCapabilityFacts | null> {
  const models = allVideoModels();
  if (models.length === 0) return null;
  const doctrines = await loadVideoDoctrines();
  return videoFactsForModel(models[0], doctrines.get(models[0].id));
}
