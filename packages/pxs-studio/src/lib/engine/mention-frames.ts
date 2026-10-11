/**
 * `@plate at 0:04` — a reference with a TIME.
 *
 * The composer already resolves `@name` to a saved asset. This reads the words after the mention
 * and turns the attachment into a FRAME: the opening still, the closing still, a still pinned at a
 * second inside the shot, or (no time, no slot) a plain reference that guides the whole shot.
 *
 *   @plate                 → reference
 *   @plate opening         → opening frame          (also: as opening · first · at 0:00)
 *   @plate closing         → closing frame          (also: as closing · last)
 *   @plate at 0:04         → still pinned at 4s     (also: at 4s · at 4 · at 0:04.5)
 *
 * The text is NOT rewritten — the agent reads the user's words as typed. Everything here is pure
 * so it is tested without a browser, and so the Video agent can place the same frames onto the
 * shots it proposes (`placeFramesOnShots`).
 */

export interface MentionAttachment {
  name: string;
  dataUrl: string;
  assetId?: string;
}

export type FrameSlotName = 'start' | 'end' | 'key' | 'reference';

export interface MentionFrame {
  url: string;
  assetId?: string;
  name: string;
  slot: FrameSlotName;
  /** Seconds into the shot — only for `key`. */
  atSec?: number;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "0:04", "0:04.5", "4s", "4", "4.5s" → seconds. */
export function parseClock(s: string): number | undefined {
  const m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = /^(\d+(?:\.\d+)?)\s*s?$/.exec(s);
  if (n) return Number(n[1]);
  return undefined;
}

export function parseFrameMentions(text: string, attachments: MentionAttachment[]): MentionFrame[] {
  const out: MentionFrame[] = [];
  for (const a of attachments) {
    if (!a.dataUrl) continue;
    const base: MentionFrame = { url: a.dataUrl, assetId: a.assetId, name: a.name, slot: 'reference' };
    if (!a.name) { out.push(base); continue; }
    // The words right after the mention decide the slot. First mention wins.
    const re = new RegExp(
      `(?:^|\\s)@${esc(a.name)}(?=\\s|$)` +
        `(?:\\s+(?:as\\s+)?(opening|first|start|closing|last|end)\\b` +
        `|\\s+at\\s+(\\d+:\\d{1,2}(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*s?)\\b)?`,
      'i',
    );
    const m = re.exec(text);
    if (!m) { out.push(base); continue; }
    const word = m[1]?.toLowerCase();
    if (word === 'opening' || word === 'first' || word === 'start') { out.push({ ...base, slot: 'start', atSec: 0 }); continue; }
    if (word === 'closing' || word === 'last' || word === 'end') { out.push({ ...base, slot: 'end' }); continue; }
    const at = m[2] ? parseClock(m[2].trim()) : undefined;
    if (at === 0) { out.push({ ...base, slot: 'start', atSec: 0 }); continue; }
    if (at != null && at > 0) { out.push({ ...base, slot: 'key', atSec: at }); continue; }
    out.push(base);
  }
  return out;
}

/** The request-shaped view of a frame list — what the video route's `shot` takes. */
export function framesToShot(frames: MentionFrame[]): {
  startFrame?: string;
  endFrame?: string;
  keyframes?: { url: string; atSec: number }[];
  references?: string[];
} {
  const start = frames.find((f) => f.slot === 'start');
  const end = frames.find((f) => f.slot === 'end');
  const keys = frames.filter((f) => f.slot === 'key' && f.atSec != null).sort((a, b) => a.atSec! - b.atSec!);
  const refs = frames.filter((f) => f.slot === 'reference');
  return {
    ...(start ? { startFrame: start.url } : {}),
    ...(end ? { endFrame: end.url } : {}),
    ...(keys.length ? { keyframes: keys.map((k) => ({ url: k.url, atSec: k.atSec! })) } : {}),
    ...(refs.length ? { references: refs.map((r) => r.url) } : {}),
  };
}

export interface PlacedShot {
  prompt: string;
  durationSec?: number;
  /** Stills pinned inside THIS shot, seconds relative to its start. */
  keyframes?: { url: string; atSec: number }[];
  /** The still the LAST shot lands on. */
  endFrame?: string;
}

/**
 * A still pinned at an ABSOLUTE second lands on the shot whose time range contains it, at the
 * second inside that shot. "0:04 — the pop" with shots of 5s / 4s / 6s is shot 1 at 4s; "0:07" is
 * shot 2 at 2s. A time past the end goes on the last shot's final second rather than being lost —
 * the user pinned it, the plan was shorter than they assumed, and silently dropping a plate is the
 * failure this exists to end. The closing still goes on the last shot.
 */
export function placeFramesOnShots<T extends { prompt: string; durationSec?: number }>(
  shots: T[],
  frames: { url: string; atSec: number }[] | undefined,
  endFrame: string | undefined,
  defaultDurationSec: number,
): (T & { keyframes?: { url: string; atSec: number }[]; endFrame?: string })[] {
  const out = shots.map((s) => ({ ...s })) as (T & { keyframes?: { url: string; atSec: number }[]; endFrame?: string })[];
  if (out.length === 0) return out;
  const durs = out.map((s) => s.durationSec ?? defaultDurationSec);
  const starts: number[] = [];
  let t = 0;
  for (const d of durs) { starts.push(t); t += d; }
  const total = t;
  for (const f of frames ?? []) {
    let i = starts.findIndex((st, k) => f.atSec >= st && f.atSec < st + durs[k]!);
    let rel: number;
    if (i < 0) {
      // Past the end (or exactly at it): the last shot, its final usable second.
      i = out.length - 1;
      rel = f.atSec >= total ? Math.max(0.25, durs[i]! - 0.25) : f.atSec - starts[i]!;
    } else {
      rel = f.atSec - starts[i]!;
    }
    const shot = out[i]!;
    shot.keyframes = [...(shot.keyframes ?? []), { url: f.url, atSec: Math.round(rel * 4) / 4 }];
  }
  if (endFrame) out[out.length - 1]!.endFrame = endFrame;
  return out;
}

/** One line the agent reads, so a plan respects what the user pinned. */
export function describePinnedFrames(shot: { startFrame?: string; endFrame?: string; keyframes?: { atSec: number; url?: string }[]; references?: string[] } | undefined): string {
  if (!shot) return '';
  const parts: string[] = [];
  // The stills are named by url so the agent can anchor shots with them (startFrame / endFrame).
  if (shot.startFrame) parts.push(`an OPENING still [${shot.startFrame}] (the first frame is given — do not describe a different opening)`);
  for (const k of shot.keyframes ?? []) parts.push(`a still pinned at ${k.atSec}s [${(k as { url?: string }).url ?? ''}] (the piece must pass through it there)`);
  if (shot.endFrame) parts.push(`a CLOSING still [${shot.endFrame}] (the last frame is given)`);
  if (shot.references?.length) parts.push(`${shot.references.length} reference image${shot.references.length === 1 ? '' : 's'} guiding the whole shot`);
  if (parts.length === 0) return '';
  return `PINNED BY THE USER: ${parts.join('; ')}. With two or more stills, ANCHOR: one shot per gap, startFrame = the still it opens on, endFrame = the still it lands on (use the urls in brackets exactly).`;
}
