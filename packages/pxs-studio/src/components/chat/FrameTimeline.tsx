'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * FrameTimeline — the shot as a SEQUENCE OF CARDS, left to right in time.
 *
 *   [Opening · 0:00] → [moment · 0:02] → [moment · 0:04] → [+] → [Closing · 0:06]
 *
 * Brian's design, fused with what the engine can do. Each card is a POSITION in the shot and carries
 * three things: an image (optional on a moment), a time, and its own instruction — "the flame bursts
 * on the upshift". The ruler underneath is the same shot as a time map: click a second to add a card
 * there. A shot is not one picture plus one sentence; it is beats, and this is where they are written.
 *
 * WHAT IS EXACT AND WHAT IS A REQUEST. A pinned still on FLUX.3 is a real parameter — the shot passes
 * through it at that frame. On other models the still rides as a reference with the time asked for in
 * words. An instruction is ALWAYS words, on every model: no model takes text per frame, so the cards'
 * notes travel as a timecoded script in the prompt. The badge says which kind of control you have,
 * because a guarantee and a polite request must never look the same.
 *
 * It renders THE SELECTED MODEL'S real slots. A slot the model does not offer is shown DISABLED with
 * the reason, never hidden — "Kling has no end-frame control" teaches the model; a missing control
 * teaches nothing. And a card the model will IGNORE is flagged on the card, never dropped silently:
 * paying for a shot that ignored half of what you pinned is the failure this whole surface exists to
 * end.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useRef, useState } from 'react';
import { Icon } from '../ui';
import { validateFrames, type FramePlan, type ShotFrame, type FrameSlot } from '../../lib/engine/shot-frames';

const CSS = `
.pxf { display: flex; flex-direction: column; gap: var(--a2ui-space-3); }
.pxf-head { display: flex; align-items: baseline; gap: var(--a2ui-space-2); }
.pxf-title { font-size: 10px; text-transform: uppercase; letter-spacing: 0.07em; font-weight: 600; color: var(--a2ui-text-tertiary); }
.pxf-dur { margin-left: auto; font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); font-variant-numeric: tabular-nums; }
.pxf-kind { font-size: 10px; letter-spacing: 0.05em; text-transform: uppercase; padding: 1px 6px; border-radius: 6px;
  border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); color: var(--a2ui-text-tertiary); }
.pxf-kind[data-native='true'] { color: var(--a2ui-accent); border-color: var(--a2ui-accent); }

/* THE STRIP — cards in time order, arrows between. Scrolls sideways; the fade says there is more. */
.pxf-strip { display: flex; align-items: flex-start; gap: 0; overflow-x: auto; padding: 2px 2px 6px; scrollbar-width: thin;
  mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent 100%);
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent 100%); }
.pxf-strip[data-end='true'] { mask-image: none; -webkit-mask-image: none; }
.pxf-arrow { flex: 0 0 auto; width: 22px; display: flex; align-items: center; justify-content: center;
  color: var(--a2ui-text-tertiary); align-self: center; margin-top: -26px; }

.pxf-card { flex: 0 0 148px; display: flex; flex-direction: column; gap: 5px; }
.pxf-card[data-off='true'] { opacity: 0.55; }
.pxf-card[data-bad='true'] .pxf-drop { border-color: var(--a2ui-warning, #d29922); }
.pxf-clabel { display: flex; align-items: baseline; gap: 6px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em;
  font-weight: 600; color: var(--a2ui-text-secondary); min-height: 14px; }
.pxf-at { color: var(--a2ui-text-tertiary); font-weight: 400; letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums; }
.pxf-drop { position: relative; aspect-ratio: 16/9; border-radius: 8px; overflow: hidden;
  border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); background: var(--a2ui-bg-secondary);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px;
  color: var(--a2ui-text-tertiary); font-size: 11px; cursor: pointer; transition: border-color .15s ease, color .15s ease; }
.pxf-drop:hover:not([data-off='true']) { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxf-drop[data-filled='true'] { border-style: solid; cursor: default; }
.pxf-drop[data-off='true'] { cursor: not-allowed; }
.pxf-drop img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.pxf-x { position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; border: none; border-radius: 999px;
  background: rgba(0,0,0,0.65); color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.pxf-time { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--a2ui-text-tertiary); }
.pxf-time input { width: 54px; padding: 2px 5px; border-radius: 6px; font: inherit; font-variant-numeric: tabular-nums;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-note { width: 100%; min-height: 48px; resize: vertical; padding: 6px 7px; border-radius: 6px; font: inherit; font-size: 11px; line-height: 1.4;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-note::placeholder { color: var(--a2ui-text-tertiary); }
.pxf-bad { font-size: 10px; color: var(--a2ui-warning, #d29922); line-height: 1.4; }
.pxf-why { font-size: 10px; color: var(--a2ui-text-tertiary); line-height: 1.4; }

/* The add card — a position with nothing on it yet. */
.pxf-add { flex: 0 0 148px; display: flex; flex-direction: column; gap: 5px; }
.pxf-addbox { aspect-ratio: 16/9; border-radius: 8px; border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border));
  background: none; color: var(--a2ui-text-tertiary); cursor: pointer; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 3px; font: inherit; font-size: 11px; }
.pxf-addbox:hover:not(:disabled) { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxf-addbox:disabled { cursor: not-allowed; opacity: 0.5; }

/* THE RULER — the same shot as a time map. Click a second to add a card there. */
.pxf-ruler { position: relative; height: 40px; border-radius: 8px; cursor: crosshair;
  background: var(--a2ui-bg-secondary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-ruler[data-off='true'] { cursor: not-allowed; opacity: 0.55; }
.pxf-tick { position: absolute; bottom: 0; width: 1px; height: 6px; background: var(--a2ui-border-default); }
.pxf-ticklbl { position: absolute; bottom: 7px; transform: translateX(-50%); font-size: 9px;
  color: var(--a2ui-text-tertiary); font-variant-numeric: tabular-nums; pointer-events: none; }
.pxf-hover { position: absolute; top: 0; bottom: 0; width: 1px; background: var(--a2ui-accent); opacity: 0.6; pointer-events: none; }
.pxf-pin { position: absolute; top: 4px; width: 28px; height: 17px; transform: translateX(-50%); border-radius: 3px;
  overflow: hidden; border: 1px solid var(--a2ui-accent); background: var(--a2ui-bg-tertiary); pointer-events: none; }
.pxf-pin[data-end='true'] { border-color: var(--a2ui-text-tertiary); opacity: 0.7; }
.pxf-pin[data-words='true'] { border-style: dashed; }
.pxf-pin img { width: 100%; height: 100%; object-fit: cover; display: block; }

/* References are not a moment in the shot — they sit apart from the strip on purpose. */
.pxf-refs { display: flex; flex-direction: column; gap: 6px; }
.pxf-reftray { display: flex; flex-wrap: wrap; gap: var(--a2ui-space-2); }
.pxf-ref { position: relative; width: 46px; height: 46px; border-radius: 8px; overflow: hidden;
  border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxf-ref img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pxf-addref { width: 46px; height: 46px; border-radius: 8px; border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border));
  background: none; color: var(--a2ui-text-tertiary); cursor: pointer; display: flex; align-items: center; justify-content: center; }
.pxf-addref:hover { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxf-addref:disabled { opacity: 0.4; cursor: not-allowed; }
.pxf-foot { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.5;
  padding-top: var(--a2ui-space-2); border-top: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
`;

export interface FrameTimelineProps {
  plan: FramePlan;
  frames: ShotFrame[];
  durationSec: number;
  onChange: (frames: ShotFrame[]) => void;
}

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `f-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Seconds as the clock a card shows — "0:02", or "0:02.5" when it is off the second. */
function clock(sec: number): string {
  const whole = Math.floor(sec);
  const frac = Math.round((sec - whole) * 100);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}${frac ? `.${String(frac).replace(/0$/, '')}` : ''}`;
}

export function FrameTimeline({ plan, frames, durationSec, onChange }: FrameTimelineProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  /** Which card (by id) or which slot the next chosen file belongs to. */
  const pending = useRef<{ slot: FrameSlot; id?: string }>({ slot: 'reference' });
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  const [stripEnd, setStripEnd] = useState(true);

  const native = plan.midShotKeyframes.native;
  const offer = (slot: FrameSlot) => plan.offers.find((o) => o.slot === slot)!;
  const keyOffer = offer('key');
  const refOffer = offer('reference');

  // Every frame gets a stable id the first time we see it — a moment can exist with no image yet,
  // so the url cannot be the key.
  const withIds = frames.map((f) => (f.id ? f : { ...f, id: newId() }));
  const at = (slot: FrameSlot) => withIds.filter((f) => f.slot === slot);
  const opening = at('start')[0];
  const closing = at('end')[0];
  const moments = at('key').slice().sort((a, b) => (a.atSec ?? 0) - (b.atSec ?? 0));
  const withImage = moments.filter((m) => m.url).length;

  // Rejections are SHOWN on the card, never silently dropped.
  const check = validateFrames(plan, withIds, durationSec);
  const badById = new Map(check.rejected.map((r) => [r.frame.id, r.reason]));

  const update = (next: ShotFrame[]) => onChange(next);
  const patch = (id: string, change: Partial<ShotFrame>) =>
    update(withIds.map((f) => (f.id === id ? { ...f, ...change } : f)));
  const remove = (id: string) => update(withIds.filter((f) => f.id !== id));

  /** Seconds, snapped to the quarter — finer than a cut can show, coarse enough to aim. */
  const snap = (t: number) => Math.round(t * 4) / 4;
  const clampInside = (t: number) => Math.min(Math.max(snap(t), 0.25), Math.max(0.25, durationSec - 0.25));

  const pick = (slot: FrameSlot, id?: string) => {
    pending.current = { slot, id };
    fileRef.current?.click();
  };

  const onFiles = (files: FileList | null) => {
    if (!files) return;
    const { slot, id } = pending.current;
    const room = slot === 'reference' ? refOffer.capacity - at('reference').length : 1;
    Array.from(files)
      .slice(0, Math.max(0, room))
      .forEach((file) => {
        const reader = new FileReader();
        reader.onload = () => {
          const url = typeof reader.result === 'string' ? reader.result : '';
          if (!url) return;
          if (id) {
            patch(id, { url });
            return;
          }
          const atSec = slot === 'start' ? 0 : slot === 'end' ? durationSec : undefined;
          update([...withIds, { id: newId(), slot, url, ...(atSec != null ? { atSec } : {}) }]);
        };
        reader.readAsDataURL(file);
      });
  };

  /** A new moment, with nothing on it yet. Images and words are added on the card. */
  const addMoment = (sec: number) => {
    if (keyOffer.capacity === 0) return;
    update([...withIds, { id: newId(), slot: 'key', url: '', atSec: clampInside(sec), note: '' }]);
  };
  /** The sensible default for "+": the middle of the largest empty stretch. */
  const nextGap = () => {
    const pts = [0, ...moments.map((m) => m.atSec ?? 0), durationSec].sort((a, b) => a - b);
    let best = { at: durationSec / 2, size: 0 };
    for (let i = 1; i < pts.length; i++) {
      const size = pts[i]! - pts[i - 1]!;
      if (size > best.size) best = { at: pts[i - 1]! + size / 2, size };
    }
    return best.at;
  };
  const secAt = (el: HTMLDivElement, clientX: number) => {
    const r = el.getBoundingClientRect();
    return snap(Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * durationSec);
  };
  const ticks = Array.from({ length: Math.floor(durationSec) + 1 }, (_, i) => i);
  const tickEvery = durationSec > 12 ? 2 : 1;
  const imagesFull = withImage >= keyOffer.capacity;

  const card = (
    f: ShotFrame | undefined,
    slot: 'start' | 'end' | 'key',
    label: string,
  ) => {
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
            if (slot === 'key') {
              if (!canImage) return;
              pick('key', id);
            } else pick(slot);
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
                  // A moment keeps its time and words when the image goes; an end slot is just empty.
                  if (slot === 'key' && id) patch(id, { url: '' });
                  else if (id) remove(id);
                }}
              >
                <Icon name="x" size={11} />
              </button>
            </>
          ) : (
            <>
              <Icon name={off ? 'info' : 'plus'} size={13} />
              <span>{off ? 'Not available' : slot === 'key' ? (canImage ? 'Image (optional)' : 'Image limit') : 'Pin an image'}</span>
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
              aria-label="Moment time in seconds"
            />
            s
            <button type="button" className="pxf-x" style={{ position: 'static', marginLeft: 'auto' }} aria-label="Remove moment" onClick={() => remove(id)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        ) : null}
        {!off && (f || slot !== 'key') ? (
          <textarea
            className="pxf-note"
            placeholder={
              slot === 'start' ? 'What is happening as it opens…' : slot === 'end' ? 'What it lands on…' : 'What happens at this moment…'
            }
            value={f?.note ?? ''}
            onChange={(e) => {
              if (id) patch(id, { note: e.target.value });
              // A note on an EMPTY end slot still needs a card to live on.
              else update([...withIds, { id: newId(), slot, url: '', atSec: slot === 'start' ? 0 : durationSec, note: e.target.value }]);
            }}
          />
        ) : null}
        {bad ? <div className="pxf-bad">{bad}</div> : off ? <div className="pxf-why">{o.unavailable}</div> : null}
      </div>
    );
  };

  const arrow = (k: string) => (
    <span className="pxf-arrow" key={k}>
      <Icon name="arrow-right" size={13} />
    </span>
  );

  return (
    <div className="pxf">
      <style>{CSS}</style>
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />

      <div className="pxf-head">
        <span className="pxf-title">Shot</span>
        {keyOffer.capacity > 0 ? (
          <span
            className="pxf-kind"
            data-native={native}
            title={
              native
                ? 'Pinned stills are a real parameter — the shot passes through them at that frame.'
                : 'Pinned stills ride along as references, with their timing asked for in the prompt. The model may or may not land them.'
            }
          >
            {native ? 'Exact frames' : 'Requested frames'}
          </span>
        ) : null}
        <span className="pxf-dur">{clock(durationSec)} shot · {withImage}/{keyOffer.capacity} stills</span>
      </div>

      {/* THE STRIP. */}
      <div
        className="pxf-strip"
        data-end={stripEnd}
        onScroll={(e) => {
          const el = e.currentTarget;
          setStripEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
        }}
        ref={(el) => {
          if (el) setStripEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 2);
        }}
      >
        {card(opening, 'start', 'Opening')}
        {moments.map((m) => (
          <span key={m.id} style={{ display: 'contents' }}>
            {arrow(`a-${m.id}`)}
            {card(m, 'key', `Moment · ${clock(m.atSec ?? 0)}`)}
          </span>
        ))}
        {arrow('a-add')}
        <div className="pxf-add">
          <div className="pxf-clabel">Add</div>
          <button
            type="button"
            className="pxf-addbox"
            disabled={keyOffer.capacity === 0}
            title={keyOffer.capacity === 0 ? keyOffer.unavailable : 'Add a moment — an instruction, with an image if you want one'}
            onClick={() => addMoment(nextGap())}
          >
            <Icon name="plus" size={14} />
            <span>Moment</span>
          </button>
        </div>
        {arrow('a-end')}
        {card(closing, 'end', 'Closing')}
      </div>

      {/* THE RULER — the same shot as a time map. */}
      <div
        className="pxf-ruler"
        data-off={keyOffer.capacity === 0}
        title={keyOffer.capacity === 0 ? keyOffer.unavailable : 'Click a second to add a moment there'}
        onMouseMove={(e) => setHoverAt(secAt(e.currentTarget, e.clientX))}
        onMouseLeave={() => setHoverAt(null)}
        onClick={(e) => addMoment(secAt(e.currentTarget, e.clientX))}
      >
        {ticks.map((t) => (
          <span key={t}>
            <span className="pxf-tick" style={{ left: `${(t / durationSec) * 100}%` }} />
            {t % tickEvery === 0 ? (
              <span className="pxf-ticklbl" style={{ left: `${(t / durationSec) * 100}%` }}>{t}s</span>
            ) : null}
          </span>
        ))}
        {opening?.url ? (
          <span className="pxf-pin" data-end="true" style={{ left: 0, transform: 'none' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={opening.url} alt="opening" />
          </span>
        ) : null}
        {closing?.url ? (
          <span className="pxf-pin" data-end="true" style={{ left: '100%', transform: 'translateX(-100%)' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={closing.url} alt="closing" />
          </span>
        ) : null}
        {moments.map((m) => (
          <span key={m.id} className="pxf-pin" data-words={!m.url} style={{ left: `${((m.atSec ?? 0) / durationSec) * 100}%` }}>
            {m.url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={m.url} alt={`moment at ${m.atSec}s`} />
            ) : null}
          </span>
        ))}
        {hoverAt != null && keyOffer.capacity > 0 ? (
          <span className="pxf-hover" style={{ left: `${(hoverAt / durationSec) * 100}%` }} />
        ) : null}
      </div>

      <div className="pxf-refs">
        <div className="pxf-clabel">
          {refOffer.label} <span className="pxf-at">· {at('reference').length}/{refOffer.capacity || 0}</span>
        </div>
        <div className="pxf-reftray">
          {at('reference').map((f) => (
            <span className="pxf-ref" key={f.id}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={f.url} alt="reference" />
              <button type="button" className="pxf-x" onClick={() => remove(f.id!)} aria-label="Remove reference">
                <Icon name="x" size={11} />
              </button>
            </span>
          ))}
          <button
            type="button"
            className="pxf-addref"
            disabled={at('reference').length >= refOffer.capacity}
            title={refOffer.capacity === 0 ? refOffer.unavailable : refOffer.hint}
            onClick={() => pick('reference')}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        <div className="pxf-why">Character, style or objects held across the WHOLE shot — not a moment in it.</div>
      </div>

      {/* The honest status of what you have just set up. */}
      <div className="pxf-foot">
        Words on a card are a script the model is asked to follow, on every model.{' '}
        {native
          ? 'Images on a card are exact here: the shot passes through them at that second.'
          : plan.midShotKeyframes.why}
      </div>
    </div>
  );
}

export default FrameTimeline;
