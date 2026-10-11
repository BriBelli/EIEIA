'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * FrameTimeline — the shot as CARDS on the canvas, left to right in time, with the camera's MOTION
 * written between them.
 *
 *   [Opening · 0:00] ─(slow push-in)→ [Mid-frame · 0:04] ─(drone pull-back)→ [Closing · 0:10]
 *
 * Brian's design, on the canvas where it has room. Each card is a POSITION in the shot: an image
 * (optional on a mid-frame), a time, and its own instruction. Each GAP between two cards is a
 * segment of the shot, and the camera's move for that segment is written there — because motion is
 * not one word for a whole shot. A fight can open locked, swoop into the second still, and pull back
 * to a drone wide by the end. This is where that is said, and the agent fills it from a brief for
 * anyone who would rather not type.
 *
 * WHAT IS EXACT AND WHAT IS A REQUEST. A pinned still on a model with native keyframes is a real
 * parameter — the shot passes through it at that frame. Elsewhere the still rides as a reference
 * with its time asked for in words. An instruction, and a camera move, are ALWAYS words — no model
 * takes text per frame — so they travel as a timecoded script in the prompt. The badge says which
 * kind of control you have, because a guarantee and a polite request must never look the same.
 *
 * It renders THE SELECTED MODEL'S real slots: a slot the model does not offer is DISABLED with the
 * reason, never hidden, and a card the model will IGNORE is flagged on the card, never dropped.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useRef } from 'react';
import { Icon } from '../ui';
import { validateFrames, type FramePlan, type ShotFrame, type FrameSlot } from '../../lib/engine/shot-frames';

/** Camera moves worth offering. Free text is always allowed — these are the common ones. */
export const CAMERA_MOTIONS = [
  'locked off',
  'slow push-in',
  'slow pull-out',
  'tracking alongside',
  'rear tracking',
  'swoop in',
  'orbit',
  'drone pull-back',
  'drone rise',
  'crane down',
  'handheld',
  'whip pan',
  'rack focus',
];

const CSS = `
.pxf { display: flex; flex-direction: column; gap: var(--a2ui-space-4); min-width: 0; }
.pxf-head { display: flex; align-items: baseline; gap: var(--a2ui-space-3); }
.pxf-kind { font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; padding: 2px 8px; border-radius: 6px;
  border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); color: var(--a2ui-text-tertiary); }
.pxf-kind[data-native='true'] { color: var(--a2ui-accent); border-color: var(--a2ui-accent); }
.pxf-dur { margin-left: auto; font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); font-variant-numeric: tabular-nums; }

/* THE STRIP — cards share the width; past four they scroll. */
.pxf-strip { display: flex; align-items: flex-start; gap: 0; overflow-x: auto; padding: 4px 2px 12px; scrollbar-width: thin; }
.pxf-card { flex: 1 1 0; min-width: 220px; max-width: 360px; display: flex; flex-direction: column; gap: 8px; }
.pxf-card[data-off='true'] { opacity: 0.55; }
.pxf-card[data-bad='true'] .pxf-drop { border-color: var(--a2ui-warning, #d29922); }
.pxf-clabel { display: flex; align-items: baseline; gap: 8px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em;
  font-weight: 600; color: var(--a2ui-text-secondary); min-height: 16px; }
.pxf-at { color: var(--a2ui-text-tertiary); font-weight: 400; letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums; }
.pxf-drop { position: relative; aspect-ratio: 16/9; border-radius: var(--a2ui-radius-md); overflow: hidden;
  border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); background: var(--a2ui-bg-secondary);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  color: var(--a2ui-text-tertiary); font-size: var(--a2ui-text-sm); cursor: pointer; transition: border-color .15s ease, color .15s ease; }
.pxf-drop:hover:not([data-off='true']) { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxf-drop[data-filled='true'] { border-style: solid; cursor: default; }
.pxf-drop[data-off='true'] { cursor: not-allowed; }
.pxf-drop img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.pxf-x { position: absolute; top: 6px; right: 6px; width: 24px; height: 24px; border: none; border-radius: 999px;
  background: rgba(0,0,0,0.65); color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.pxf-time { display: flex; align-items: center; gap: 6px; font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); }
.pxf-time input { width: 64px; padding: 4px 6px; border-radius: 6px; font: inherit; font-variant-numeric: tabular-nums;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-note { width: 100%; min-height: 64px; resize: vertical; padding: 8px 10px; border-radius: var(--a2ui-radius-md); font: inherit; font-size: var(--a2ui-text-sm); line-height: 1.45;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-note::placeholder { color: var(--a2ui-text-tertiary); }
.pxf-bad { font-size: var(--a2ui-text-xs); color: var(--a2ui-warning, #d29922); line-height: 1.4; }
.pxf-why { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.4; }

/* THE SEGMENT — between two cards: the camera's move for that stretch of the shot. */
.pxf-seg { flex: 0 0 150px; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 0 8px; align-self: flex-start; margin-top: 70px; }
.pxf-seg-arrow { display: flex; align-items: center; gap: 6px; color: var(--a2ui-text-tertiary); font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; }
.pxf-seg-line { flex: 1; height: 1px; background: var(--a2ui-border-default); min-width: 24px; }
.pxf-seg input { width: 100%; padding: 6px 8px; border-radius: 6px; font: inherit; font-size: 11px; text-align: center;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-seg input:focus { border-style: solid; border-color: var(--a2ui-accent); outline: none; }
.pxf-seg input::placeholder { color: var(--a2ui-text-tertiary); }
.pxf-seg-span { font-size: 10px; color: var(--a2ui-text-tertiary); font-variant-numeric: tabular-nums; }

/* ADD — a position with nothing on it yet. */
.pxf-add { flex: 0 0 150px; align-self: flex-start; margin-top: 24px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  min-height: 120px; border-radius: var(--a2ui-radius-md); border: 1px dashed var(--a2ui-border-default); background: none; color: var(--a2ui-text-tertiary);
  cursor: pointer; font: inherit; font-size: var(--a2ui-text-xs); }
.pxf-add:hover:not(:disabled) { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxf-add:disabled { cursor: not-allowed; opacity: 0.5; }
.pxf-foot { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.5; }
`;

export interface FrameTimelineProps {
  plan: FramePlan;
  frames: ShotFrame[];
  durationSec: number;
  onChange: (frames: ShotFrame[]) => void;
  /** The camera's move per segment, keyed by the segment's position (0 = opening → next card). */
  segments: Record<number, string>;
  onSegmentsChange: (segments: Record<number, string>) => void;
}

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `f-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Seconds as the clock a card shows — "0:02", or "0:02.5" when it is off the second. */
export function clock(sec: number): string {
  const whole = Math.floor(sec);
  const frac = Math.round((sec - whole) * 100);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}${frac ? `.${String(frac).replace(/0$/, '')}` : ''}`;
}

/**
 * The positions of the shot in order: opening, mid-frames by time, closing. A missing end slot is
 * still a POSITION (time 0 / the duration) — a segment needs two ends even before anything is on them.
 */
export function shotPositions(frames: ShotFrame[], durationSec: number): { id?: string; slot: 'start' | 'key' | 'end'; atSec: number }[] {
  const mids = frames.filter((f) => f.slot === 'key').slice().sort((a, b) => (a.atSec ?? 0) - (b.atSec ?? 0));
  const start = frames.find((f) => f.slot === 'start');
  const end = frames.find((f) => f.slot === 'end');
  return [
    { id: start?.id, slot: 'start', atSec: 0 },
    ...mids.map((m) => ({ id: m.id, slot: 'key' as const, atSec: m.atSec ?? 0 })),
    { id: end?.id, slot: 'end', atSec: durationSec },
  ];
}

export function FrameTimeline({ plan, frames, durationSec, onChange, segments = {}, onSegmentsChange }: FrameTimelineProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pending = useRef<{ slot: FrameSlot; id?: string }>({ slot: 'start' });

  const native = plan.midShotKeyframes.native;
  const offer = (slot: FrameSlot) => plan.offers.find((o) => o.slot === slot)!;
  const keyOffer = offer('key');

  const withIds = frames.map((f) => (f.id ? f : { ...f, id: newId() }));
  const at = (slot: FrameSlot) => withIds.filter((f) => f.slot === slot);
  const opening = at('start')[0];
  const closing = at('end')[0];
  const mids = at('key').slice().sort((a, b) => (a.atSec ?? 0) - (b.atSec ?? 0));
  const withImage = mids.filter((m) => m.url).length;

  const check = validateFrames(plan, withIds, durationSec);
  const badById = new Map(check.rejected.map((r) => [r.frame.id, r.reason]));

  const update = (next: ShotFrame[]) => onChange(next);
  const patch = (id: string, change: Partial<ShotFrame>) => update(withIds.map((f) => (f.id === id ? { ...f, ...change } : f)));
  const remove = (id: string) => update(withIds.filter((f) => f.id !== id));

  const snap = (t: number) => Math.round(t * 4) / 4;
  const clampInside = (t: number) => Math.min(Math.max(snap(t), 0.25), Math.max(0.25, durationSec - 0.25));

  const pick = (slot: FrameSlot, id?: string) => {
    pending.current = { slot, id };
    fileRef.current?.click();
  };
  const onFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const { slot, id } = pending.current;
    const file = files[0]!;
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      if (!url) return;
      if (id) { patch(id, { url }); return; }
      const atSec = slot === 'start' ? 0 : slot === 'end' ? durationSec : undefined;
      update([...withIds, { id: newId(), slot, url, ...(atSec != null ? { atSec } : {}) }]);
    };
    reader.readAsDataURL(file);
  };

  /** The middle of the largest empty stretch — where the next mid-frame most likely wants to be. */
  const nextGap = () => {
    const pts = [0, ...mids.map((m) => m.atSec ?? 0), durationSec].sort((a, b) => a - b);
    let best = { at: durationSec / 2, size: 0 };
    for (let i = 1; i < pts.length; i++) {
      const size = pts[i]! - pts[i - 1]!;
      if (size > best.size) best = { at: pts[i - 1]! + size / 2, size };
    }
    return best.at;
  };
  const addMidFrame = () => {
    if (keyOffer.capacity === 0) return;
    update([...withIds, { id: newId(), slot: 'key', url: '', atSec: clampInside(nextGap()), note: '' }]);
  };
  const imagesFull = withImage >= keyOffer.capacity;

  const card = (f: ShotFrame | undefined, slot: 'start' | 'end' | 'key', label: string) => {
    const o = offer(slot);
    const off = o.capacity === 0;
    const id = f?.id;
    const bad = id ? badById.get(id) : undefined;
    const timeLabel = slot === 'start' ? '0:00' : slot === 'end' ? clock(durationSec) : undefined;
    const canImage = slot === 'key' ? !imagesFull || !!f?.url : !off;
    return (
      <div className="pxf-card" data-off={off} data-bad={!!bad} key={id ?? slot}>
        <div className="pxf-clabel">
          {label}
          {timeLabel ? <span className="pxf-at">· {timeLabel}</span> : null}
        </div>
        <div
          className="pxf-drop"
          data-off={off || (slot === 'key' && !canImage)}
          data-filled={!!f?.url}
          title={off ? o.unavailable : f?.url ? undefined : o.hint}
          onClick={() => {
            if (off || f?.url) return;
            if (slot === 'key') { if (!canImage) return; pick('key', id); } else pick(slot, id);
          }}
        >
          {f?.url ? (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={f.url} alt={label} />
              <button
                type="button"
                className="pxf-x"
                aria-label={`Remove ${label} image`}
                onClick={(e) => {
                  e.stopPropagation();
                  // The card keeps its time and words when the image goes.
                  if (id) patch(id, { url: '' });
                }}
              >
                <Icon name="x" size={12} />
              </button>
            </>
          ) : (
            <>
              <Icon name={off ? 'info' : 'plus'} size={15} />
              <span>{off ? 'Not available' : slot === 'key' ? (canImage ? 'Image (optional)' : 'Image limit reached') : 'Pin an image'}</span>
            </>
          )}
        </div>
        {slot === 'key' && f && id ? (
          <div className="pxf-time">
            at
            <input
              type="number"
              min={0.25}
              max={Math.max(0.25, durationSec - 0.25)}
              step={0.25}
              value={f.atSec ?? 0}
              onChange={(e) => patch(id, { atSec: clampInside(Number(e.target.value)) })}
              aria-label="Mid-frame time in seconds"
            />
            s
            <button type="button" className="pxf-x" style={{ position: 'static', marginLeft: 'auto' }} aria-label="Remove mid-frame" onClick={() => remove(id)}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ) : null}
        {!off ? (
          <textarea
            className="pxf-note"
            placeholder={slot === 'start' ? 'What is happening as it opens…' : slot === 'end' ? 'What it lands on…' : 'What happens at this second…'}
            value={f?.note ?? ''}
            onChange={(e) => {
              if (id) patch(id, { note: e.target.value });
              // Words on an EMPTY end slot still need a card to live on.
              else update([...withIds, { id: newId(), slot, url: '', atSec: slot === 'start' ? 0 : durationSec, note: e.target.value }]);
            }}
          />
        ) : null}
        {bad ? <div className="pxf-bad">{bad}</div> : off ? <div className="pxf-why">{o.unavailable}</div> : null}
      </div>
    );
  };

  // The segments: one between each pair of positions, in order.
  const positions = shotPositions(withIds, durationSec);
  const segment = (i: number) => {
    const from = positions[i]!;
    const to = positions[i + 1]!;
    return (
      <div className="pxf-seg" key={`seg-${i}`}>
        <div className="pxf-seg-arrow" style={{ alignSelf: 'stretch' }}>
          <span className="pxf-seg-line" />
          camera
          <span className="pxf-seg-line" />
          <Icon name="arrow-right" size={12} />
        </div>
        <input
          list="pxf-motions"
          value={segments[i] ?? ''}
          placeholder="how the camera moves…"
          onChange={(e) => onSegmentsChange({ ...segments, [i]: e.target.value })}
          aria-label={`Camera move from ${clock(from.atSec)} to ${clock(to.atSec)}`}
        />
        <span className="pxf-seg-span">{clock(from.atSec)} → {clock(to.atSec)}</span>
      </div>
    );
  };

  return (
    <div className="pxf">
      <style>{CSS}</style>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
      <datalist id="pxf-motions">
        {CAMERA_MOTIONS.map((m) => <option key={m} value={m} />)}
      </datalist>

      <div className="pxf-head">
        {keyOffer.capacity > 0 ? (
          <span
            className="pxf-kind"
            data-native={native}
            title={native ? 'Pinned stills are a real parameter — the shot passes through them at that frame.' : 'Pinned stills ride along as references, with their timing asked for in the prompt.'}
          >
            {native ? 'Exact frames' : 'Requested frames'}
          </span>
        ) : null}
        <span className="pxf-dur">{clock(durationSec)} shot · {withImage}/{keyOffer.capacity} stills · {Math.max(1, positions.length - 1)} camera moves</span>
      </div>

      <div className="pxf-strip">
        {card(opening, 'start', 'Opening')}
        {mids.map((m, i) => (
          <span key={m.id} style={{ display: 'contents' }}>
            {segment(i)}
            {card(m, 'key', `Mid-frame · ${clock(m.atSec ?? 0)}`)}
          </span>
        ))}
        {segment(mids.length)}
        {card(closing, 'end', 'Closing')}
        <button
          type="button"
          className="pxf-add"
          disabled={keyOffer.capacity === 0}
          title={keyOffer.capacity === 0 ? keyOffer.unavailable : 'Add a mid-frame — an instruction at a second, with an image if you want one'}
          onClick={addMidFrame}
        >
          <Icon name="plus" size={16} />
          <span>Mid-frame</span>
        </button>
      </div>

      <div className="pxf-foot">
        Words on a card and camera moves between cards are a script the model is asked to follow, on every model.{' '}
        {native ? 'Images on a card are exact here: the shot passes through them at that second.' : plan.midShotKeyframes.why}
      </div>
    </div>
  );
}

export default FrameTimeline;
