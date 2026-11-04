/**
 * The editor's row → the render request. Pure, so every rule here is tested.
 *
 * THE MODEL OF THE ROW
 *   A SLOT is a moment: an image (optional), words (what is happening), and how long it plays.
 *   Between two slots is a TRANSITION: on, with words for how the camera gets from one to the next;
 *   or off, meaning nothing is said about the move.
 *   The row is ONE video — two frames or twenty. To make another video, start another row.
 *
 * HOW IT RENDERS
 *   One generation when the model can hold it: the first slot's image opens the clip, each later
 *   slot's image is a keyframe at the second that slot starts, the last slot's image is also where
 *   the clip lands, and each slot's words are the script at its second. No seams.
 *   Otherwise a chain — one clip per slot, each opening on its image (or on the frame the previous
 *   clip ended on) and landing on the next slot's image where the model takes an end frame — joined
 *   into one video when it finishes.
 */

export interface EditorSlot {
  url: string;
  note?: string;
  /** How long this moment plays. Every frame has one, including the last. */
  durationSec: number;
}

export interface EditorGap {
  /** Default true. Off = no custom camera words for this move. Nothing else changes. */
  transition?: boolean;
  camera?: string;
}

export interface EditorModel {
  /** Mid-clip stills the model takes natively, or null when it takes none. */
  keyframesMax: number | null;
  maxDurationSec: number;
  /** Does the model land on a given end image? */
  endFrame: boolean;
}

export interface PlannedBeat {
  prompt: string;
  durationSec: number;
  startFrame?: string;
  endFrame?: string;
  keyframes?: { url: string; atSec: number }[];
  timeline?: { atSec: number; note: string }[];
}

export interface EditorPlan {
  beats: PlannedBeat[];
  /** one = one continuous generation · chain = one clip per frame, joined into one video */
  mode: 'one' | 'chain';
  totalSec: number;
}

const trim = (s: string | undefined) => (s ?? '').trim();

/** The second each frame starts at, within a run of frames. */
export function slotStarts(slots: EditorSlot[]): number[] {
  const starts: number[] = [];
  let t = 0;
  for (const s of slots) {
    starts.push(t);
    t += s.durationSec;
  }
  return starts;
}

/** The frame's words plus its transition's camera words, as one script line. */
function lineFor(slot: EditorSlot, gap: EditorGap | undefined, isLast: boolean): string {
  const cam = !isLast && gap?.transition !== false ? trim(gap?.camera) : '';
  return [trim(slot.note), cam ? `camera: ${cam}` : ''].filter(Boolean).join('; ');
}

/** One continuous generation for a run of frames. Returns null when the model cannot hold it. */
function planOne(slots: EditorSlot[], gaps: EditorGap[], model: EditorModel, context: string): PlannedBeat | null {
  if (model.keyframesMax === null && slots.length > 2) return null;
  const total = slots.reduce((t, s) => t + s.durationSec, 0);
  if (total <= 0 || total > model.maxDurationSec) return null;
  const starts = slotStarts(slots);
  const last = slots.length - 1;

  const keyframes: { url: string; atSec: number }[] = [];
  for (let k = 1; k <= last; k++) {
    const s = slots[k]!;
    const at = starts[k]!;
    if (!s.url || at <= 0 || at >= total) continue;
    // The last frame's image is where the clip lands. On a keyframe model it is ALSO a keyframe at
    // its start when it has time to play, so the ending holds instead of being a final frame the
    // clip rushes to; where the model takes no end frame, that keyframe is the only way to reach
    // it at all. On a model with no keyframes it is the end frame, full stop.
    if (k === last) {
      if (model.keyframesMax === null) continue;
      if (model.endFrame && s.durationSec < 1) continue;
    }
    keyframes.push({ url: s.url, atSec: at });
  }
  const mids = keyframes.length;
  if (mids > 0 && (model.keyframesMax === null || mids > model.keyframesMax)) return null;

  const timeline: { atSec: number; note: string }[] = [];
  slots.forEach((s, k) => {
    const line = lineFor(s, gaps[k], k === last);
    if (line) timeline.push({ atSec: starts[k]!, note: line });
  });

  const lastUrl = slots[last]?.url;
  return {
    prompt: context || 'The scene unfolds as scripted.',
    durationSec: total,
    ...(slots[0]?.url ? { startFrame: slots[0].url } : {}),
    ...(model.endFrame && lastUrl && last > 0 ? { endFrame: lastUrl } : {}),
    ...(keyframes.length ? { keyframes } : {}),
    ...(timeline.length ? { timeline } : {}),
  };
}

/** One clip per frame, for a run the model cannot hold in one generation. */
function planChain(slots: EditorSlot[], gaps: EditorGap[], model: EditorModel, context: string): PlannedBeat[] {
  const last = slots.length - 1;
  return slots.map((s, k) => {
    const next = k < last ? slots[k + 1] : undefined;
    const cam = k < last && gaps[k]?.transition !== false ? trim(gaps[k]?.camera) : '';
    const prompt =
      [
        trim(s.note) ? `Opens on: ${trim(s.note)}.` : '',
        cam ? `Camera: ${cam}.` : '',
        next && trim(next.note) ? `Ends on: ${trim(next.note)}.` : '',
        context,
      ]
        .filter(Boolean)
        .join(' ') || `Frame ${k + 1}.`;
    return {
      prompt,
      durationSec: Math.min(s.durationSec, model.maxDurationSec),
      // No image = open on the frame the previous clip ended on; the chain does that itself.
      ...(s.url ? { startFrame: s.url } : {}),
      ...(model.endFrame && next?.url ? { endFrame: next.url } : {}),
    };
  });
}

export function planEditorRender(slots: EditorSlot[], gaps: EditorGap[], model: EditorModel, context: string): EditorPlan {
  const ctx = trim(context);
  const totalSec = slots.reduce((t, s) => t + s.durationSec, 0);
  if (slots.length === 0) return { beats: [], mode: 'one', totalSec: 0 };
  const one = planOne(slots, gaps, model, ctx);
  if (one) return { beats: [one], mode: 'one', totalSec };
  return { beats: planChain(slots, gaps, model, ctx), mode: 'chain', totalSec };
}

/** The Render button — one video, however many generations it takes underneath. */
export function renderLabel(plan: EditorPlan): string {
  void plan;
  return 'Render video';
}
