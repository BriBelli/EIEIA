'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * ReferencePlan — "how each model will use your references", generated, before you spend.
 *
 * The user attaches photos and never tags them. The server reads what each one is (person, pet,
 * object, place, style) and plans every selected model against its real input channels; this panel
 * renders that plan. A row per model says what it will do in one line. A FIELD appears only where a
 * real decision exists — which likeness Ideogram keeps, which three Grok takes, whether Recraft uses
 * your photos for the look or sits this one out — with the sensible default already selected. The
 * render runs the same plan with the same defaults, so this is a preview of the request, not a guess.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../ui';
import { useChatTurnsStore } from '../../store/chat-turns-store';
import type { ModelReferenceView, ReferenceRead } from '../../lib/engine/reference-choices';

const CSS = `
.pxc-rp { display: flex; flex-direction: column; gap: var(--a2ui-space-2); margin-top: var(--a2ui-space-1); }
.pxc-rp-head { display: flex; align-items: baseline; gap: var(--a2ui-space-2);
  font-size: var(--a2ui-text-xs); text-transform: uppercase; letter-spacing: 0.05em;
  font-weight: var(--a2ui-font-semibold); color: var(--a2ui-text-tertiary); }
.pxc-rp-head span { text-transform: none; letter-spacing: 0; font-weight: var(--a2ui-font-normal); }
.pxc-rp-reading { font-size: var(--a2ui-text-sm); color: var(--a2ui-text-tertiary); display: flex; align-items: center; gap: 8px; }
.pxc-rp-row { border: 1px solid var(--pxs-border-subtle); border-radius: 12px; padding: 10px 12px;
  display: flex; flex-direction: column; gap: 8px; background: var(--a2ui-bg-primary, transparent); }
.pxc-rp-line { display: flex; align-items: center; gap: 10px; min-width: 0; }
.pxc-rp-dot { width: 7px; height: 7px; border-radius: 999px; flex-shrink: 0; background: var(--a2ui-text-disabled); }
.pxc-rp-dot[data-tone='good'] { background: var(--a2ui-success); }
.pxc-rp-dot[data-tone='partial'] { background: var(--a2ui-warning); }
.pxc-rp-name { font-size: var(--a2ui-text-sm); font-weight: var(--a2ui-font-semibold); color: var(--a2ui-text-primary); white-space: nowrap; }
.pxc-rp-what { font-size: var(--a2ui-text-sm); color: var(--a2ui-text-secondary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pxc-rp-mini { margin-left: auto; display: flex; gap: 3px; flex-shrink: 0; }
.pxc-rp-mini img { width: 20px; height: 20px; border-radius: 5px; object-fit: cover; display: block; }
.pxc-rp-mini img[data-off='true'] { opacity: 0.22; filter: grayscale(1); }
.pxc-rp-ask { font-size: var(--a2ui-text-sm); color: var(--a2ui-text-primary); }
.pxc-rp-picks { display: flex; flex-wrap: wrap; gap: 8px; }
.pxc-rp-pick { position: relative; width: 56px; padding: 0; border: none; background: none; cursor: pointer;
  display: flex; flex-direction: column; gap: 4px; align-items: center; font-family: var(--a2ui-font-family); }
.pxc-rp-pick img { width: 56px; height: 56px; border-radius: 10px; object-fit: cover; display: block;
  box-shadow: 0 0 0 1px var(--pxs-border-subtle); opacity: 0.45; transition: opacity var(--a2ui-transition-fast), box-shadow var(--a2ui-transition-fast); }
.pxc-rp-pick[data-on='true'] img { opacity: 1; box-shadow: 0 0 0 2px var(--a2ui-accent); }
.pxc-rp-pick:hover img { opacity: 1; }
.pxc-rp-pick span { font-size: 11px; color: var(--a2ui-text-tertiary); max-width: 56px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pxc-rp-pick[data-on='true'] span { color: var(--a2ui-text-primary); }
.pxc-rp-check { position: absolute; top: 4px; right: 4px; width: 16px; height: 16px; border-radius: 999px;
  background: var(--a2ui-accent); color: #fff; display: flex; align-items: center; justify-content: center; }
.pxc-rp-modes { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.pxc-rp-mode { text-align: left; padding: 8px 10px; border-radius: 10px; cursor: pointer;
  border: 1px solid var(--pxs-border-subtle); background: transparent; font-family: var(--a2ui-font-family);
  display: flex; flex-direction: column; gap: 3px; transition: border-color var(--a2ui-transition-fast); }
.pxc-rp-mode:hover { border-color: var(--a2ui-border-default); }
.pxc-rp-mode[data-on='true'] { border-color: var(--a2ui-accent); background: var(--a2ui-accent-subtle); }
.pxc-rp-mode b { font-size: var(--a2ui-text-sm); font-weight: var(--a2ui-font-semibold); color: var(--a2ui-text-primary); }
.pxc-rp-mode small { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.4; }
.pxc-rp-note { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); }
`;

/** One short word under a thumbnail — what the system read it as. */
const KIND_WORD: Record<ReferenceRead['kind'], string> = {
  person: 'Person',
  animal: 'Pet',
  object: 'Object',
  place: 'Setting',
  style: 'Style',
};

export function kindWord(read: ReferenceRead | null | undefined): string | undefined {
  return read ? KIND_WORD[read.kind] : undefined;
}

const short = (label: string) => label.split('(')[0].trim();

export interface ReferencePlanProps {
  refs: string[];
  /** The models this render will go to (manual: the picks; auto: the last fan or the lead model). */
  modelIds: string[];
  /** Auto mode: the router picks at render time — say so, so the list reads as a preview. */
  auto?: boolean;
  /** The reads, lifted so the thumbnails above can caption themselves. */
  onReads?: (reads: (ReferenceRead | null)[]) => void;
}

export function ReferencePlan({ refs, modelIds, auto, onReads }: ReferencePlanProps) {
  const choices = useChatTurnsStore((s) => s.referenceChoices);
  const setChoice = useChatTurnsStore((s) => s.setReferenceChoice);
  const clearChoices = useChatTurnsStore((s) => s.clearReferenceChoices);

  // Reads belong to ONE set of images — keyed so a changed set never reuses another set's reads.
  const [readsFor, setReadsFor] = useState<{ key: string; reads: (ReferenceRead | null)[] } | null>(null);
  const [views, setViews] = useState<ModelReferenceView[]>([]);
  const [reading, setReading] = useState(false);

  // A new set of images invalidates the answers (they point at images by position) and the reads.
  const refsKey = useMemo(() => refs.map((r) => `${r.length}:${r.slice(-24)}`).join('|'), [refs]);
  const reads = readsFor?.key === refsKey ? readsFor.reads : null;
  const firstRefs = useRef(true);
  useEffect(() => {
    if (firstRefs.current) {
      firstRefs.current = false;
      return;
    }
    clearChoices();
  }, [refsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const modelsKey = modelIds.join(',');
  const choicesKey = JSON.stringify(choices);

  useEffect(() => {
    if (refs.length === 0) {
      setViews([]);
      return;
    }
    const key = refsKey;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      // First pass sends the images (the server reads them, cached by content). After that only the
      // answers change, so send the reads back instead of re-uploading megabytes of image data.
      const body = reads ? { reads, models: modelIds, choices } : { references: refs, models: modelIds, choices };
      if (!reads) setReading(true);
      try {
        const res = await fetch('/api/reference-plan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { reads: (ReferenceRead | null)[]; models: ModelReferenceView[] };
        if (!reads) {
          setReadsFor({ key, reads: data.reads });
          onReads?.(data.reads);
        }
        setViews(data.models);
      } catch {
        /* aborted or offline — the panel just stays as it was; the render still plans server-side */
      } finally {
        if (!ctrl.signal.aborted) setReading(false);
      }
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [refsKey, modelsKey, choicesKey, reads === null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (refs.length === 0) return null;

  const nameOf = (i: number) => reads?.[i]?.name ?? `Reference ${i + 1}`;
  const wordOf = (i: number) => kindWord(reads?.[i]) ?? `#${i + 1}`;

  return (
    <div className="pxc-rp">
      <style>{CSS}</style>
      <div className="pxc-rp-head">
        How each model uses them
        {auto && <span>· auto picks at render — previewing {views.length === 1 ? 'the lead model' : 'the last picks'}</span>}
      </div>

      {reading && views.length === 0 && (
        <div className="pxc-rp-reading">
          <Icon name="loader" size={13} className="animate-spin" /> Reading your references…
        </div>
      )}

      {views.map((v) => {
        const d = v.decision;
        const used = new Set(v.used);
        return (
          <div key={v.modelId} className="pxc-rp-row">
            <div className="pxc-rp-line">
              <span className="pxc-rp-dot" data-tone={v.tone} />
              <span className="pxc-rp-name">{short(v.label)}</span>
              <span className="pxc-rp-what" title={v.headline}>{v.headline}</span>
              {!d && (
                <span className="pxc-rp-mini">
                  {refs.map((src, i) => (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      key={i}
                      src={src}
                      alt={nameOf(i)}
                      data-off={!used.has(i)}
                      title={used.has(i) ? nameOf(i) : `${nameOf(i)} — ${v.dropped.find((x) => x.index === i)?.why ?? 'not used'}`}
                    />
                  ))}
                </span>
              )}
            </div>

            {d?.kind === 'pick' && (
              <>
                <div className="pxc-rp-ask">{d.prompt}</div>
                <div className="pxc-rp-picks" role={d.max === 1 ? 'radiogroup' : 'group'} aria-label={d.prompt}>
                  {d.options.map((i) => {
                    const on = d.selected.includes(i);
                    return (
                      <button
                        key={i}
                        type="button"
                        className="pxc-rp-pick"
                        data-on={on}
                        role={d.max === 1 ? 'radio' : 'checkbox'}
                        aria-checked={on}
                        title={nameOf(i)}
                        onClick={() => {
                          if (d.max === 1) {
                            setChoice(v.modelId, { use: [i] });
                            return;
                          }
                          // Toggle within the cap; at the cap, a new pick replaces the oldest one.
                          const cur = d.selected.filter((x) => x !== i);
                          const next = on ? cur : [...(cur.length >= d.max ? cur.slice(1) : cur), i];
                          setChoice(v.modelId, next.length > 0 ? { use: next } : null);
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={refs[i]} alt={nameOf(i)} />
                        {on && (
                          <span className="pxc-rp-check">
                            <Icon name="check" size={10} />
                          </span>
                        )}
                        <span>{wordOf(i)}</span>
                      </button>
                    );
                  })}
                </div>
                {d.max > 1 && <div className="pxc-rp-note">{d.selected.length} of {d.max} chosen</div>}
              </>
            )}

            {d?.kind === 'mode' && (
              <>
                <div className="pxc-rp-ask">{d.prompt}</div>
                <div className="pxc-rp-modes" role="radiogroup" aria-label={d.prompt}>
                  {d.options.map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      className="pxc-rp-mode"
                      role="radio"
                      aria-checked={d.selected === o.id}
                      data-on={d.selected === o.id}
                      onClick={() => setChoice(v.modelId, o.id === 'style' ? null : { mode: o.id })}
                    >
                      <b>{o.label}</b>
                      <small>{o.detail}</small>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default ReferencePlan;
