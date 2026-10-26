'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * AnchorEditor — the video editor: IMAGES ANCHOR THE VIDEO.
 *
 *   [anchor 1] ──(what happens · 5s)──▶ [anchor 2] ──(what happens · 5s)──▶ [anchor 3] ──▶ [+]
 *
 * This is how AI video is actually made (the fight-scene method): the images are the anchors the
 * model holds on to, and each GAP between two anchors is one clip — the first image is its start
 * frame, the next image is its end frame, and the words say what happens between them. Render the
 * row and the clips chain into one continuous piece; the seams are the anchors themselves, so there
 * is nothing to bridge.
 *
 * Every slot carries its own words; the gap between two slots is a clip with a length. Nothing
 * here renders until the one button is pressed, and the price is said before it.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useRef } from 'react';
import { Icon } from '../ui';

export interface Anchor {
  id: string;
  url: string;
  /** What this moment is — the slot's own prompt. Works with or without an image. */
  note?: string;
}
export interface Gap {
  /** How long the clip from this slot to the next runs. */
  durationSec: number;
  /**
   * The CAMERA between the two slots — how it gets from this image to the next: "a smooth 90°
   * rotation from the face to the side view", "push in through the swing". The slots say what is
   * happening; this says how it is shot. It is what makes two stills one move.
   */
  camera?: string;
  /**
   * A HARD CUT between the two slots: no motion between them — image A, then image B. One
   * continuous generation cannot cut, so a cut splits the row into separate generations at this
   * point, joined into one video at the end. Needs an image on the next slot to cut TO.
   */
  cut?: boolean;
}

const CSS = `
.pxa { display: flex; flex-direction: column; gap: var(--a2ui-space-4); min-width: 0; }
/* A flex row that WRAPS — the cards fill the canvas and flow to the next line; nothing scrolls sideways. */
.pxa-row { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 20px 16px; padding: 8px 4px 16px; }
.pxa-anchor { flex: 1 1 240px; max-width: 420px; display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: var(--a2ui-radius-lg); background: var(--a2ui-bg-secondary); box-shadow: 0 0 0 1px var(--pxs-border-subtle, var(--a2ui-border)); }
.pxa-note { width: 100%; min-height: 72px; resize: vertical; padding: 8px 10px; border-radius: var(--a2ui-radius-md); font: inherit; font-size: var(--a2ui-text-sm); line-height: 1.45;
  background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxa-note::placeholder { color: var(--a2ui-text-tertiary); }
.pxa-note:focus { outline: none; border-color: var(--a2ui-accent); }
.pxa-label { display: flex; align-items: center; gap: 8px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; font-weight: 600; color: var(--a2ui-text-secondary); min-height: 26px; }
.pxa-label .pxa-tools { margin-left: auto; }
.pxa-n { width: 18px; height: 18px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center; font-size: 10px; color: #fff; background: var(--pxs-brand-primary); }
.pxa-img { position: relative; aspect-ratio: 16/9; background: var(--a2ui-bg-tertiary); border-radius: var(--a2ui-radius-md); overflow: hidden; border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); background: var(--a2ui-bg-secondary);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; color: var(--a2ui-text-tertiary); font-size: var(--a2ui-text-sm); cursor: pointer; }
.pxa-img[data-filled='true'] { border-style: solid; cursor: default; }
.pxa-img:hover:not([data-filled='true']) { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxa-img img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.pxa-x { position: absolute; top: 6px; right: 6px; width: 24px; height: 24px; border: none; border-radius: 999px; background: rgba(0,0,0,0.65); color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.pxa-tools { display: flex; gap: 2px; }
.pxa-ico { width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center; border: none; background: none; border-radius: 6px; color: var(--a2ui-text-tertiary); cursor: pointer; }
.pxa-ico:hover:not(:disabled) { color: var(--a2ui-text-primary); background: var(--a2ui-bg-hover); }
.pxa-ico:disabled { opacity: 0.3; cursor: default; }
.pxa-ico[data-flip='true'] svg { transform: rotate(180deg); }

/* THE GAP — one clip. */
.pxa-gap { flex: 1 1 200px; max-width: 320px; display: flex; flex-direction: column; gap: 8px; padding: 44px 0 0; }
.pxa-cam { width: 100%; min-height: 84px; resize: vertical; padding: 8px 10px; border-radius: var(--a2ui-radius-md); font: inherit; font-size: var(--a2ui-text-sm); line-height: 1.45;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); }
.pxa-cam::placeholder { color: var(--a2ui-text-tertiary); }
.pxa-cam:focus { outline: none; border-style: solid; border-color: var(--a2ui-accent); }
.pxa-cam-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--a2ui-text-tertiary); display: flex; align-items: center; gap: 8px; }
.pxa-cut { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; text-transform: none; letter-spacing: 0; font-size: 11px; color: var(--a2ui-text-secondary); cursor: pointer; }
.pxa-sw { position: relative; width: 28px; height: 16px; border-radius: 999px; border: none; cursor: pointer; background: var(--a2ui-bg-tertiary); box-shadow: inset 0 0 0 1px var(--pxs-border-subtle); padding: 0; transition: background .15s ease; }
.pxa-sw::after { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: var(--a2ui-text-tertiary); transition: transform .15s ease, background .15s ease; }
.pxa-sw[data-on='true'] { background: var(--pxs-brand-secondary); box-shadow: none; }
.pxa-sw[data-on='true']::after { transform: translateX(12px); background: #fff; }
.pxa-cutnote { font-size: 11px; color: var(--a2ui-text-tertiary); line-height: 1.4; min-height: 84px; display: flex; align-items: center; padding: 8px 10px; border-radius: var(--a2ui-radius-md); border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); }
.pxa-gap-head { display: flex; align-items: center; gap: 6px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--a2ui-text-tertiary); }
.pxa-gap-line { flex: 1; height: 1px; background: var(--a2ui-border-default); }
.pxa-dur { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--a2ui-text-tertiary); }
.pxa-dur input { width: 56px; padding: 4px 6px; border-radius: 6px; font: inherit; font-variant-numeric: tabular-nums; background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }

.pxa-add { flex: 1 1 240px; max-width: 420px; align-self: stretch; min-height: 180px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  border-radius: var(--a2ui-radius-lg); border: 1px dashed var(--a2ui-border-default); background: none; color: var(--a2ui-text-tertiary); cursor: pointer; font: inherit; font-size: var(--a2ui-text-sm); padding: 0 12px; }
.pxa-add:hover { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxa-empty { padding: var(--a2ui-space-6) 0; color: var(--a2ui-text-tertiary); font-size: var(--a2ui-text-sm); line-height: 1.6; max-width: 520px; }
.pxa-foot { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.5; }
`;

export interface AnchorEditorProps {
  anchors: Anchor[];
  gaps: Gap[];
  onChange: (anchors: Anchor[], gaps: Gap[]) => void;
  maxDurationSec: number;
  /** The model's honest word on end frames: true when it lands on a given still. */
  endFrameSupported: boolean;
  endFrameWhy?: string;
  onClear?: () => void;
}

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `a-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function AnchorEditor({ anchors, gaps, onChange, maxDurationSec, endFrameSupported, endFrameWhy, onClear }: AnchorEditorProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pending = useRef<{ replace?: string }>({});

  /** Gaps follow anchors: always exactly anchors.length − 1, old lengths kept by position. */
  const fit = (a: Anchor[], g: Gap[]): Gap[] =>
    Array.from({ length: Math.max(0, a.length - 1) }, (_, i) => g[i] ?? { durationSec: Math.min(5, maxDurationSec) });

  const pick = (replace?: string) => {
    pending.current = { replace };
    fileRef.current?.click();
  };
  const onFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const { replace } = pending.current;
    const list = Array.from(files);
    let next = [...anchors];
    let done = 0;
    list.forEach((file, idx) => {
      const reader = new FileReader();
      reader.onload = () => {
        const url = typeof reader.result === 'string' ? reader.result : '';
        if (url) {
          if (replace && idx === 0) next = next.map((a) => (a.id === replace ? { ...a, url } : a));
          else next = [...next, { id: newId(), url }];
        }
        done += 1;
        if (done === list.length) onChange(next, fit(next, gaps));
      };
      reader.readAsDataURL(file);
    });
  };
  const remove = (id: string) => {
    const i = anchors.findIndex((a) => a.id === id);
    const next = anchors.filter((a) => a.id !== id);
    // Removing an anchor merges the two gaps around it: keep the earlier one's words.
    const g = [...gaps];
    if (i > 0 && i < gaps.length) g.splice(i, 1);
    else if (i === 0) g.splice(0, 1);
    else g.splice(g.length - 1, 1);
    onChange(next, fit(next, g));
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= anchors.length) return;
    const next = [...anchors];
    const [a] = next.splice(from, 1);
    next.splice(to, 0, a!);
    onChange(next, fit(next, gaps));
  };
  const setGap = (i: number, change: Partial<Gap>) => onChange(anchors, fit(anchors, gaps).map((g, k) => (k === i ? { ...g, ...change } : g)));

  const safeGaps = fit(anchors, gaps);
  const total = safeGaps.reduce((t, g) => t + g.durationSec, 0);

  return (
    <div className="pxa">
      <style>{CSS}</style>
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />

      {anchors.length === 0 ? (
        <div className="pxa-empty">
          <b style={{ color: 'var(--a2ui-text-primary)' }}>Slots anchor the video.</b> Add a slot for each point the piece passes through, in order, and
          click a slot to give it an image — or leave it empty to let that moment land where it lands. Between two slots is one clip: say what happens
          there and how long it runs. Render the row and it comes back as one video.
        </div>
      ) : null}

      <div className="pxa-row">
        {anchors.map((a, i) => (
          <span key={a.id} style={{ display: 'contents' }}>
            <div className="pxa-anchor">
              <div className="pxa-label">
                <span className="pxa-n">{i + 1}</span> {i === 0 ? 'Opens on' : i === anchors.length - 1 ? 'Ends on' : 'Slot'}
                <div className="pxa-tools">
                  <button type="button" className="pxa-ico" data-flip="true" disabled={i === 0} onClick={() => move(i, i - 1)} title="Move earlier"><Icon name="arrow-right" size={13} /></button>
                  <button type="button" className="pxa-ico" disabled={i === anchors.length - 1} onClick={() => move(i, i + 1)} title="Move later"><Icon name="arrow-right" size={13} /></button>
                  {a.url ? <button type="button" className="pxa-ico" onClick={() => pick(a.id)} title="Replace the image"><Icon name="refresh-cw" size={13} /></button> : null}
                  <button type="button" className="pxa-ico" onClick={() => remove(a.id)} title="Remove this slot"><Icon name="x" size={13} /></button>
                </div>
              </div>
              <div className="pxa-img" data-filled={!!a.url} onClick={() => { if (!a.url) pick(a.id); }} title={a.url ? undefined : 'Choose an image (optional)'}>
                {a.url ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={a.url} alt={`anchor ${i + 1}`} />
                    <button type="button" className="pxa-x" aria-label="Remove image" title="Remove the image — the slot stays" onClick={(e) => { e.stopPropagation(); onChange(anchors.map((x) => (x.id === a.id ? { ...x, url: '' } : x)), gaps); }}>
                      <Icon name="x" size={12} />
                    </button>
                  </>
                ) : (
                  <><Icon name="plus" size={15} /><span>Choose an image (optional)</span></>
                )}
              </div>
              <textarea
                className="pxa-note"
                value={a.note ?? ''}
                placeholder={i === 0 ? 'What is happening as it opens…' : i === anchors.length - 1 ? 'What it ends on…' : 'What is happening at this moment…'}
                onChange={(e) => onChange(anchors.map((x) => (x.id === a.id ? { ...x, note: e.target.value } : x)), gaps)}
                aria-label={`Slot ${i + 1} prompt`}
              />
            </div>

            {i < anchors.length - 1 ? (
              <div className="pxa-gap">
                <div className="pxa-gap-head"><span className="pxa-gap-line" />clip {i + 1}<span className="pxa-gap-line" /><Icon name="arrow-right" size={12} /></div>
                <span className="pxa-cam-label">
                  {safeGaps[i]?.cut ? 'Cut' : `Camera, ${i + 1} → ${i + 2}`}
                  <label className="pxa-cut" title="A hard cut: image A, then image B, no motion between. Rendered as separate generations and joined.">
                    <button type="button" className="pxa-sw" role="switch" aria-checked={!!safeGaps[i]?.cut} data-on={safeGaps[i]?.cut ? 'true' : 'false'} onClick={() => setGap(i, { cut: !safeGaps[i]?.cut })} aria-label="Hard cut" />
                    cut
                  </label>
                </span>
                {safeGaps[i]?.cut ? (
                  <div className="pxa-cutnote">
                    {anchors[i + 1]?.url
                      ? `Hard cut: the piece ends on slot ${i + 1}'s moment, then starts fresh on slot ${i + 2}'s image. Rendered separately and joined.`
                      : `A cut needs an image on slot ${i + 2} to cut to — add one, or turn the cut off to let the camera carry through.`}
                  </div>
                ) : (
                  <textarea
                    className="pxa-cam"
                    value={safeGaps[i]?.camera ?? ''}
                    placeholder="How the camera gets from this image to the next — e.g. a smooth 90° rotation from the face to the side view. Empty = the model decides."
                    onChange={(e) => setGap(i, { camera: e.target.value })}
                    aria-label={`Camera move from slot ${i + 1} to slot ${i + 2}`}
                  />
                )}
                <div className="pxa-dur">
                  Duration
                  <input type="number" min={2} max={maxDurationSec} step={1} value={safeGaps[i]?.durationSec ?? 5} onChange={(e) => setGap(i, { durationSec: Math.max(2, Math.min(maxDurationSec, Math.round(Number(e.target.value) || 5))) })} aria-label={`Duration of clip ${i + 1}`} />
                  s
                </div>
              </div>
            ) : null}
          </span>
        ))}
        {/* ONE action: add a slot. It is empty until you click it and choose an image — and it can
            stay empty, meaning the clip before it lands where it lands. */}
        <button
          type="button"
          className="pxa-add"
          onClick={() => { const next = [...anchors, { id: newId(), url: '' }]; onChange(next, fit(next, gaps)); }}
          title="Add a slot — click it to choose an image, or leave it empty"
        >
          <Icon name="plus" size={18} />
          <span>Add slot</span>
        </button>
      </div>

      {anchors.length >= 2 ? (
        <div className="pxa-foot" style={{ display: 'flex', gap: 12, alignItems: 'baseline' }}>
          <span style={{ flex: 1 }}>
            {anchors.filter((a) => a.url).length}/{anchors.length} images · {safeGaps.length} {safeGaps.length === 1 ? 'clip' : 'clips'} · {total}s total.{' '}
            {anchors.some((a) => !a.url)
              ? 'An empty slot is bridged: that clip opens on the frame the one before it ended on.'
              : endFrameSupported
                ? 'Each clip starts on its image and lands on the next — the seams are the images, so the piece is continuous.'
                : `${endFrameWhy ?? 'This model does not take an end frame'} — each clip starts on its image; the landing is asked for in words.`}
          </span>
          {onClear ? <button type="button" className="pxa-ico" style={{ width: 'auto', padding: '0 8px', fontSize: 11 }} onClick={onClear} title="Clear the editor">Clear</button> : null}
        </div>
      ) : null}
    </div>
  );
}

export default AnchorEditor;
