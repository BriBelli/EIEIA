/**
 * The editor's row → the render request. Pure, so every rule here is tested.
 *
 * THE METHOD (the fight-scene method; nothing added)
 *   A FRAME is an image (optional) and words. Consecutive frames make a CLIP: the first image is
 *   where the clip starts, the next image is where it lands, the words are what happens between,
 *   and the clip is short — the images make it deterministic. Clips are joined into ONE video.
 *   Two frames or twenty, the row is one video. To make another video, start another row.
 *
 *   Frame 1 ──clip 1──▶ Frame 2 ──clip 2──▶ Frame 3
 *
 * A frame's duration is the length of the clip that leaves it, so the last frame has none.
 * A frame with no image: the clip before it lands where it lands, and the clip after it opens on
 * the frame the previous clip actually ended on (the chain bridges that).
 * A transition's words ride with the clip they describe; a transition that is off adds nothing.
 *
 * What is deliberately NOT here: one long generation with the images as mid-point keyframes and a
 * timecoded script. It was tried; past ~8s the model drifts (lights reversing, a second car).
 */

export interface EditorSlot {
  url: string;
  /** What happens from this frame to the next. On the last frame: what it ends on. */
  note?: string;
  /** Length of the clip that leaves this frame. Unused on the last frame. */
  durationSec: number;
}

export interface EditorGap {
  /** Default true. Off = no custom camera words for this clip. Nothing else changes. */
  transition?: boolean;
  camera?: string;
}

export interface EditorModel {
  maxDurationSec: number;
  /** Does the model land on a given end image? */
  endFrame: boolean;
}

export interface PlannedBeat {
  prompt: string;
  durationSec: number;
  startFrame?: string;
  endFrame?: string;
}

export interface EditorPlan {
  beats: PlannedBeat[];
  totalSec: number;
}

const trim = (s: string | undefined) => (s ?? '').trim();

/** Length of the clip that leaves each frame — the last frame has no clip. */
export function clipDurations(slots: EditorSlot[], maxDurationSec: number): number[] {
  return slots.slice(0, -1).map((s) => Math.max(1, Math.min(maxDurationSec, Math.round(s.durationSec))));
}

export function planEditorRender(slots: EditorSlot[], gaps: EditorGap[], model: EditorModel, context: string): EditorPlan {
  const ctx = trim(context);
  if (slots.length < 2) return { beats: [], totalSec: 0 };
  const durations = clipDurations(slots, model.maxDurationSec);
  const last = slots.length - 1;

  const beats: PlannedBeat[] = slots.slice(0, -1).map((s, i) => {
    const next = slots[i + 1]!;
    const cam = gaps[i]?.transition !== false ? trim(gaps[i]?.camera) : '';
    const ending = i + 1 === last ? trim(next.note) : '';
    // One short instruction: what happens, how it is shot, where it ends (last clip only), the
    // shared context. No labels, no script — the images carry the structure.
    const prompt = [trim(s.note), cam, ending ? `Ends on ${ending}` : '', ctx]
      .filter(Boolean)
      .map((p) => (/[.!?]$/.test(p) ? p : `${p}.`))
      .join(' ');
    return {
      prompt: prompt || `From frame ${i + 1} to frame ${i + 2}.`,
      durationSec: durations[i]!,
      ...(s.url ? { startFrame: s.url } : {}),
      ...(model.endFrame && next.url ? { endFrame: next.url } : {}),
    };
  });

  return { beats, totalSec: durations.reduce((t, d) => t + d, 0) };
}

/** The Render button — one video, however many clips it takes underneath. */
export function renderLabel(plan: EditorPlan): string {
  void plan;
  return 'Render video';
}
