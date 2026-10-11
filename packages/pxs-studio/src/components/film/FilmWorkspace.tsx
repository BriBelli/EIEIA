'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * FilmWorkspace — the Film section: the cut.
 *
 *   [clip] → (transition) → [clip] → (transition) → [clip] → [+ Add]
 *
 * Brian's design. Clips in play order, left to right; between each pair a box for the transition
 * ("cut" when empty — "dissolve 0.5s", "the flame carries over" when not); a card at the end to
 * add the next one. Drag a card to move it, or use its arrows. One button assembles the sequence
 * into one file.
 *
 * It is a SECTION, not a panel inside Video — there is no room for it there, and it is a different
 * job: Video makes clips, Film decides what they are for. The agent stays docked on the right, the
 * same conversation as everywhere else.
 *
 * Nothing here renders anything. Reorder, remove, transition text, assemble — all free of a model
 * call, so none of it asks for confirmation. The cut is a RECORD (a `sequence` per project): work
 * you did, kept. Assembling reads it; the assembled file is a saved asset with the clips as lineage.
 *
 * Honest limit, stated on the surface: transitions are recorded and sent with the cut, but the
 * assembler today joins clips with straight cuts. The instruction is kept so the next assembler
 * honors it; the label says "recorded" rather than pretending.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../ui';
import { toastManager } from '../Toast';
import { StageViewer, type StageImage } from '../chat/ImageStage';
import { downloadAsset } from '../../lib/download-asset';
import { useChatTurnsStore } from '../../store/chat-turns-store';
import { ChainPanel } from '../chat/ChainPanel';
import { MEDIA_MODELS } from '../../lib/engine/media-registry';

const CSS = `
.pxfm { position: relative; flex: 1; display: flex; min-width: 0; }
.pxfm-main { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--a2ui-bg-app); }
.pxfm-head { display: flex; align-items: center; gap: var(--a2ui-space-3); padding: var(--a2ui-space-5) var(--a2ui-space-6) var(--a2ui-space-3); }
.pxfm-label { font-size: var(--a2ui-text-xs); font-weight: var(--a2ui-font-semibold); text-transform: uppercase; letter-spacing: 0.05em; color: var(--a2ui-text-tertiary); }
.pxfm-meta { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); font-variant-numeric: tabular-nums; }
.pxfm-spacer { flex: 1; }
.pxfm-btn { height: 36px; padding: 0 16px; display: inline-flex; align-items: center; gap: 8px; border-radius: var(--a2ui-radius-md);
  font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-sm); font-weight: var(--a2ui-font-medium); cursor: pointer; white-space: nowrap;
  border: 1px solid transparent; transition: filter .15s ease, color .15s ease, border-color .15s ease; }
.pxfm-btn[data-kind="go"] { background: linear-gradient(135deg, var(--pxs-brand-primary), var(--pxs-brand-secondary)); color: #fff; }
.pxfm-btn[data-kind="go"]:hover { filter: brightness(1.06); }
.pxfm-btn[data-kind="quiet"] { background: none; color: var(--a2ui-text-secondary); border-color: var(--a2ui-border-default); }
.pxfm-btn[data-kind="quiet"]:hover { color: var(--a2ui-text-primary); border-color: var(--a2ui-border-strong); }
.pxfm-btn:disabled { opacity: 0.5; cursor: default; filter: none; }

.pxfm-scroll { flex: 1; overflow: auto; padding: var(--a2ui-space-2) var(--a2ui-space-6) var(--a2ui-space-8); display: flex; flex-direction: column; gap: var(--a2ui-space-6); }

/* THE SEQUENCE — one row, left to right in time. Scrolls sideways. */
.pxfm-seq { display: flex; align-items: flex-start; gap: 0; overflow-x: auto; padding: 4px 2px 10px; scrollbar-width: thin; min-height: 250px; }
.pxfm-card { flex: 0 0 236px; display: flex; flex-direction: column; gap: 6px; border-radius: var(--a2ui-radius-lg); padding: 8px;
  background: var(--a2ui-bg-secondary); box-shadow: 0 0 0 1px var(--pxs-border-subtle, var(--a2ui-border)); cursor: grab; transition: box-shadow .15s ease, opacity .15s ease; }
.pxfm-card[data-dragging="true"] { opacity: 0.4; }
.pxfm-card[data-over="true"] { box-shadow: 0 0 0 2px var(--a2ui-accent); }
.pxfm-card:active { cursor: grabbing; }
.pxfm-thumb { position: relative; aspect-ratio: 16/9; border-radius: var(--a2ui-radius-md); overflow: hidden; background: #000; }
.pxfm-thumb video { width: 100%; height: 100%; object-fit: cover; display: block; }
.pxfm-thumb-n { position: absolute; top: 6px; left: 6px; width: 20px; height: 20px; border-radius: 999px; display: flex; align-items: center; justify-content: center;
  font-size: 11px; font-weight: 600; color: #fff; background: var(--pxs-brand-primary); }
.pxfm-thumb-dur { position: absolute; bottom: 6px; right: 6px; padding: 1px 6px; border-radius: 6px; font-size: 10px; font-variant-numeric: tabular-nums;
  color: #fff; background: rgba(0,0,0,0.65); }
.pxfm-thumb-play { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #fff; opacity: 0; transition: opacity .15s ease; background: rgba(0,0,0,0.25); cursor: pointer; border: none; }
.pxfm-thumb:hover .pxfm-thumb-play { opacity: 1; }
.pxfm-prompt { font-size: 11px; line-height: 1.4; color: var(--a2ui-text-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 31px; }
.pxfm-model { font-size: 10px; color: var(--a2ui-text-tertiary); }
.pxfm-actions { display: flex; align-items: center; gap: 2px; }
.pxfm-ico { width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center; border: none; background: none; border-radius: 6px;
  color: var(--a2ui-text-tertiary); cursor: pointer; }
.pxfm-ico:hover:not(:disabled) { color: var(--a2ui-text-primary); background: var(--a2ui-bg-hover); }
.pxfm-ico:disabled { opacity: 0.3; cursor: default; }
.pxfm-ico[data-flip="true"] svg { transform: rotate(180deg); }

/* THE TRANSITION — between two clips. A cut when empty; an instruction when not. */
.pxfm-tr { flex: 0 0 132px; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 0 8px; align-self: center; margin-top: -40px; }
.pxfm-tr-arrow { color: var(--a2ui-text-tertiary); display: flex; align-items: center; gap: 6px; font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; }
.pxfm-tr textarea { width: 100%; min-height: 56px; resize: vertical; padding: 6px 8px; border-radius: var(--a2ui-radius-md); font: inherit; font-size: 11px; line-height: 1.4;
  background: var(--a2ui-bg-secondary); color: var(--a2ui-text-primary); border: 1px dashed var(--pxs-border-subtle, var(--a2ui-border)); text-align: center; }
.pxfm-tr textarea:focus { border-style: solid; border-color: var(--a2ui-accent); outline: none; }
.pxfm-tr textarea::placeholder { color: var(--a2ui-text-tertiary); }

/* ADD — a position with nothing on it yet. */
.pxfm-add { flex: 0 0 236px; align-self: stretch; min-height: 180px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  border-radius: var(--a2ui-radius-lg); border: 1px dashed var(--a2ui-border-default); background: none; color: var(--a2ui-text-tertiary); cursor: pointer;
  font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-sm); transition: color .15s ease, border-color .15s ease; }
.pxfm-add:hover { color: var(--a2ui-text-primary); border-color: var(--a2ui-accent); }

/* THE PICKER — the project's clips not yet in the cut. */
.pxfm-picker { border-radius: var(--a2ui-radius-lg); padding: var(--a2ui-space-4); background: var(--a2ui-bg-secondary); box-shadow: 0 0 0 1px var(--pxs-border-subtle, var(--a2ui-border)); display: flex; flex-direction: column; gap: var(--a2ui-space-3); }
.pxfm-picker-head { display: flex; align-items: center; gap: var(--a2ui-space-3); }
.pxfm-picker-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: var(--a2ui-space-3); }
.pxfm-pick { position: relative; aspect-ratio: 16/9; border-radius: var(--a2ui-radius-md); overflow: hidden; background: #000; border: none; padding: 0; cursor: pointer; box-shadow: 0 0 0 1px var(--pxs-border-subtle, var(--a2ui-border)); }
.pxfm-pick:hover { box-shadow: 0 0 0 2px var(--a2ui-accent); }
.pxfm-pick video { width: 100%; height: 100%; object-fit: cover; display: block; }
.pxfm-pick-label { position: absolute; left: 6px; bottom: 6px; right: 6px; font-size: 10px; color: #fff; text-align: left; text-shadow: 0 1px 2px rgba(0,0,0,0.8); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

/* ASSEMBLED — the files this cut has produced. */
.pxfm-scenes { display: flex; flex-direction: column; gap: var(--a2ui-space-3); }
.pxfm-scene { display: flex; gap: var(--a2ui-space-4); align-items: flex-start; border-radius: var(--a2ui-radius-lg); padding: var(--a2ui-space-3);
  background: var(--a2ui-bg-secondary); box-shadow: 0 0 0 1px var(--pxs-border-subtle, var(--a2ui-border)); }
.pxfm-scene video { width: 320px; max-width: 48%; border-radius: var(--a2ui-radius-md); background: #000; }
.pxfm-scene-body { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pxfm-scene-title { font-size: var(--a2ui-text-sm); color: var(--a2ui-text-primary); font-weight: var(--a2ui-font-medium); }

.pxfm-plan { border-radius: var(--a2ui-radius-lg); padding: var(--a2ui-space-4); background: var(--a2ui-bg-secondary); box-shadow: 0 0 0 1px var(--pxs-border-subtle, var(--a2ui-border)); max-width: 880px; }
.pxfm-empty { padding: var(--a2ui-space-8) 0; color: var(--a2ui-text-tertiary); font-size: var(--a2ui-text-sm); line-height: 1.6; max-width: 460px; }
.pxfm-note { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.5; }
.pxfm-alert { padding: var(--a2ui-space-3); border-radius: var(--a2ui-radius-md); font-size: var(--a2ui-text-sm); color: var(--a2ui-warning, #d29922);
  border: 1px solid color-mix(in srgb, var(--a2ui-warning, #d29922) 40%, transparent); }
`;

interface Clip {
  assetId: string;
  url: string;
  durationSec?: number;
  hasAudio?: boolean;
  modelLabel?: string;
  prompt?: string;
  createdAt?: number;
}
interface SceneAsset extends Clip {
  fromClips?: string[];
}
interface Item {
  clipAssetId: string;
  transition?: string;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;

export interface FilmWorkspaceProps {
  renderConversation: () => React.ReactNode;
  /** The agent's plan — when it proposes several shots in order, THIS is where they render. */
  plan?: {
    modelId?: string;
    shot?: { resolution?: string; aspectRatio?: string; audio?: boolean; startFrame?: string; references?: string[] };
    beats?: { prompt: string; durationSec?: number; keyframes?: { url: string; atSec: number }[]; timeline?: { atSec: number; note: string }[]; endFrame?: string; startFrame?: string }[];
  } | null;
}

export function FilmWorkspace({ renderConversation, plan }: FilmWorkspaceProps) {
  const threadId = useChatTurnsStore((st) => st.threadId);
  const setActiveMedium = useChatTurnsStore((st) => st.setActiveMedium);
  const videoModelId = useChatTurnsStore((st) => st.videoModelId);
  const shots = plan?.beats && plan.beats.length >= 2 ? plan.beats : null;
  const [reloadTick, setReloadTick] = useState(0);

  const [clips, setClips] = useState<Clip[]>([]);
  const [scenes, setScenes] = useState<SceneAsset[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [picking, setPicking] = useState(false);
  const [assembling, setAssembling] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [viewer, setViewer] = useState<number | null>(null);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [overIdx, setOverIdx] = useState<number | null>(null);

  // ── Load: the project's clips + its saved cut. ─────────────────────────────────────────────────
  useEffect(() => {
    if (!threadId) { setClips([]); setScenes([]); setItems([]); setLoaded(true); return; }
    let cancelled = false;
    setLoaded(false);
    (async () => {
      try {
        const [cr, sr] = await Promise.all([
          fetch(`/api/sequences/clips?thread_id=${encodeURIComponent(threadId)}`, { cache: 'no-store' }),
          fetch(`/api/sequences?thread_id=${encodeURIComponent(threadId)}`, { cache: 'no-store' }),
        ]);
        const cd = cr.ok ? ((await cr.json()) as { clips?: Clip[]; scenes?: SceneAsset[] }) : {};
        const sd = sr.ok ? ((await sr.json()) as { sequence?: { items?: Item[] } }) : {};
        if (cancelled) return;
        const list = cd.clips ?? [];
        setClips(list);
        setScenes(cd.scenes ?? []);
        // A saved cut wins. Clips it points at that no longer exist are dropped, quietly — the
        // asset is gone, there is nothing to show for it.
        const have = new Set(list.map((c) => c.assetId));
        const saved = (sd.sequence?.items ?? []).filter((i) => have.has(i.clipAssetId));
        // What the saved cut says, plus anything that landed here since (a chain mid-render).
        setItems((prev) => {
          const extra = prev.filter((i) => have.has(i.clipAssetId) && !saved.some((s) => s.clipAssetId === i.clipAssetId));
          return [...saved, ...extra];
        });
      } catch {
        /* the section shows what it has */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [threadId, reloadTick]);

  // ── Persist: every change to the cut is the next PUT, debounced. ──────────────────────────────
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const queueSave = useCallback((next: Item[]) => {
    dirty.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      if (!threadId) return;
      dirty.current = false;
      void fetch('/api/sequences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thread_id: threadId, items: next }),
      }).catch(() => { dirty.current = true; });
    }, 500);
  }, [threadId]);
  const commit = useCallback((next: Item[]) => {
    setItems(next);
    queueSave(next);
  }, [queueSave]);

  const byId = useMemo(() => new Map(clips.map((c) => [c.assetId, c])), [clips]);
  const inCut = items.map((i) => byId.get(i.clipAssetId)).filter((c): c is Clip => !!c);
  const totalSec = inCut.reduce((t, c) => t + (c.durationSec ?? 0), 0);
  const available = clips.filter((c) => !items.some((i) => i.clipAssetId === c.assetId));

  const move = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
    const next = [...items];
    const [it] = next.splice(from, 1);
    next.splice(to, 0, it!);
    commit(next);
  };
  const remove = (idx: number) => commit(items.filter((_, i) => i !== idx));
  const add = (clipAssetId: string) => { commit([...items, { clipAssetId }]); setPicking(false); };
  const setTransition = (idx: number, transition: string) =>
    commit(items.map((it, i) => (i === idx ? { ...it, transition } : it)));

  // ── Assemble: the one button that makes a file. ────────────────────────────────────────────────
  const assemble = useCallback(async () => {
    if (inCut.length < 2) return;
    setAssembling(true);
    setError(undefined);
    try {
      const res = await fetch('/api/sequences/assemble', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clipAssetIds: items.map((i) => i.clipAssetId),
          transitions: items.map((i) => i.transition ?? ''),
          thread_id: threadId,
        }),
      });
      const data = (await res.json()) as { asset?: SceneAsset; error?: string };
      if (!res.ok || !data.asset) throw new Error(data.error || `HTTP ${res.status}`);
      setScenes((prev) => [data.asset!, ...prev]);
      toastManager.success('Assembled — saved to Assets');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not assemble the sequence.');
    } finally {
      setAssembling(false);
    }
  }, [inCut.length, items, threadId]);

  const viewerImages: StageImage[] = inCut.map((c, i) => ({ url: c.url, modelLabel: c.modelLabel ?? 'Clip', index: i, turnId: c.assetId, assetId: c.assetId }));
  const hasTransitions = items.slice(0, -1).some((i) => i.transition?.trim());

  // ── Agent pane (same chrome as Video). ─────────────────────────────────────────────────────────
  const [agentOpen, setAgentOpen] = useState(true);
  const [agentW, setAgentW] = useState(360);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const onMove = useCallback((e: MouseEvent) => {
    const d = drag.current;
    if (!d) return;
    setAgentW(Math.max(300, Math.min(640, d.w + (d.x - e.clientX))));
  }, []);
  const onUp = useCallback(() => {
    drag.current = null;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, [onMove]);
  const startResize = (e: React.MouseEvent) => {
    drag.current = { x: e.clientX, w: agentW };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  };
  useEffect(() => () => onUp(), [onUp]);

  return (
    <div className="pxfm">
      <style>{CSS}</style>

      <div className="pxfm-main">
        <div className="pxfm-head">
          <span className="pxfm-label">Film</span>
          {inCut.length > 0 ? (
            <span className="pxfm-meta">{inCut.length} {inCut.length === 1 ? 'clip' : 'clips'} · {clock(totalSec)}</span>
          ) : null}
          <span className="pxfm-spacer" />
          {clips.length > 0 ? (
            <button type="button" className="pxfm-btn" data-kind="quiet" onClick={() => setActiveMedium('video')} title="Render another shot in Video">
              <Icon name="sparkles" size={14} /> Render a shot
            </button>
          ) : null}
          <button
            type="button"
            className="pxfm-btn"
            data-kind="go"
            disabled={inCut.length < 2 || assembling}
            onClick={() => void assemble()}
            title={inCut.length < 2 ? 'Two or more clips make a film' : 'Join the clips, in this order, into one file'}
          >
            {assembling ? <Icon name="loader" size={15} /> : <Icon name="check" size={15} />}
            {assembling ? 'Assembling…' : 'Assemble'}
          </button>
        </div>

        <div className="pxfm-scroll">
          {/* THE SHOTS — the agent's plan renders HERE, and each clip drops into the sequence as it lands. */}
          {shots ? (
            <div className="pxfm-plan">
              <ChainPanel
                beats={shots}
                modelId={videoModelId ?? plan?.modelId ?? 'seedance-2.5'}
                resolution={plan?.shot?.resolution}
                aspectRatio={plan?.shot?.aspectRatio}
                audio={plan?.shot?.audio ?? !!MEDIA_MODELS.find((m) => m.id === (videoModelId ?? plan?.modelId))?.video?.nativeAudio}
                threadId={threadId ?? undefined}
                startFrame={plan?.shot?.startFrame}
                references={plan?.shot?.references}
                onClip={(c) => {
                  // Into the sequence, in render order, once. Then the grid of clips catches up.
                  setClips((prev) => (prev.some((x) => x.assetId === c.assetId) ? prev : [...prev, { assetId: c.assetId, url: c.url }]));
                  setItems((prev) => {
                    if (prev.some((i) => i.clipAssetId === c.assetId)) return prev;
                    const next = [...prev, { clipAssetId: c.assetId }];
                    queueSave(next);
                    return next;
                  });
                  setReloadTick((n) => n + 1);
                }}
              />
            </div>
          ) : null}

          {!loaded ? null : clips.length === 0 && !shots ? (
            <div className="pxfm-empty">
              Nothing to cut yet.
              <br />
              Render shots in <button type="button" className="pxfm-btn" data-kind="quiet" style={{ height: 28, padding: '0 10px', verticalAlign: 'middle' }} onClick={() => setActiveMedium('video')}>Video</button> — every clip
              lands in this project, and you add them here in the order they should play.
            </div>
          ) : (
            <>
              {/* THE SEQUENCE */}
              <div className="pxfm-seq" onDragOver={(e) => e.preventDefault()}>
                {inCut.map((c, i) => (
                  <div key={c.assetId} style={{ display: 'contents' }}>
                    <div
                      className="pxfm-card"
                      draggable
                      data-dragging={dragIdx === i}
                      data-over={overIdx === i && dragIdx !== null && dragIdx !== i}
                      onDragStart={(e) => { setDragIdx(i); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnter={() => setOverIdx(i)}
                      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                      onDrop={(e) => { e.preventDefault(); if (dragIdx !== null) move(dragIdx, i); setDragIdx(null); setOverIdx(null); }}
                      onDragEnd={() => { setDragIdx(null); setOverIdx(null); }}
                    >
                      <div className="pxfm-thumb">
                        <video src={c.url} muted loop playsInline preload="metadata" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />
                        <span className="pxfm-thumb-n">{i + 1}</span>
                        {c.durationSec ? <span className="pxfm-thumb-dur">{clock(c.durationSec)}{c.hasAudio ? ' · sound' : ''}</span> : null}
                        <button type="button" className="pxfm-thumb-play" onClick={() => setViewer(i)} title="Play">
                          <Icon name="eye" size={22} />
                        </button>
                      </div>
                      <div className="pxfm-prompt" title={c.prompt}>{c.prompt || '—'}</div>
                      <div className="pxfm-model">{c.modelLabel}</div>
                      <div className="pxfm-actions">
                        <button type="button" className="pxfm-ico" data-flip="true" onClick={() => move(i, i - 1)} disabled={i === 0} title="Move earlier">
                          <Icon name="arrow-right" size={13} />
                        </button>
                        <button type="button" className="pxfm-ico" onClick={() => move(i, i + 1)} disabled={i === inCut.length - 1} title="Move later">
                          <Icon name="arrow-right" size={13} />
                        </button>
                        <span style={{ flex: 1 }} />
                        <button type="button" className="pxfm-ico" onClick={() => void downloadAsset({ url: c.url, kind: 'video', prompt: c.prompt, modelLabel: c.modelLabel, assetId: c.assetId })} title="Download clip">
                          <Icon name="download" size={13} />
                        </button>
                        <button type="button" className="pxfm-ico" onClick={() => remove(i)} title="Remove from the cut (the clip stays in the project)">
                          <Icon name="x" size={13} />
                        </button>
                      </div>
                    </div>

                    {i < inCut.length - 1 ? (
                      <div className="pxfm-tr">
                        <span className="pxfm-tr-arrow"><Icon name="arrow-right" size={12} /> {items[i]?.transition?.trim() ? 'transition' : 'cut'}</span>
                        <textarea
                          value={items[i]?.transition ?? ''}
                          placeholder="Cut — or say how: dissolve 0.5s, the flame carries over…"
                          onChange={(e) => setTransition(i, e.target.value)}
                          aria-label={`Transition from clip ${i + 1} to clip ${i + 2}`}
                        />
                      </div>
                    ) : (
                      <div className="pxfm-tr" style={{ flexBasis: 40, padding: 0 }}>
                        <span className="pxfm-tr-arrow"><Icon name="arrow-right" size={12} /></span>
                      </div>
                    )}
                  </div>
                ))}

                <button type="button" className="pxfm-add" onClick={() => setPicking((p) => !p)} title="Add a clip to the cut">
                  <Icon name="plus" size={18} />
                  <span>{inCut.length === 0 ? 'Add the first clip' : 'Add a clip'}</span>
                  {available.length > 0 ? <span className="pxfm-note">{available.length} in this project not yet in the cut</span> : null}
                </button>
              </div>

              {/* THE PICKER */}
              {picking ? (
                <div className="pxfm-picker">
                  <div className="pxfm-picker-head">
                    <span className="pxfm-label">Clips in this project</span>
                    <span className="pxfm-spacer" />
                    <button type="button" className="pxfm-btn" data-kind="quiet" style={{ height: 30 }} onClick={() => setActiveMedium('video')}>
                      <Icon name="sparkles" size={13} /> Render a new shot
                    </button>
                    <button type="button" className="pxfm-ico" onClick={() => setPicking(false)} title="Close"><Icon name="x" size={14} /></button>
                  </div>
                  {available.length === 0 ? (
                    <div className="pxfm-note">Every clip in this project is already in the cut.</div>
                  ) : (
                    <div className="pxfm-picker-grid">
                      {available.map((c) => (
                        <button key={c.assetId} type="button" className="pxfm-pick" onClick={() => add(c.assetId)} title={c.prompt || 'Add to the cut'}>
                          <video src={c.url} muted loop playsInline preload="metadata" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />
                          <span className="pxfm-pick-label">{c.durationSec ? `${clock(c.durationSec)} · ` : ''}{c.modelLabel ?? 'Clip'}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}

              {hasTransitions ? (
                <div className="pxfm-note">
                  Transitions are recorded with the cut and sent to the assembler. Today it joins clips with straight cuts; your instructions are kept on the
                  assembled file for when it honors them.
                </div>
              ) : null}
              {error ? <div className="pxfm-alert">{error}</div> : null}

              {/* ASSEMBLED */}
              {scenes.length > 0 ? (
                <div>
                  <div className="pxfm-head" style={{ padding: '0 0 10px' }}>
                    <span className="pxfm-label">Assembled</span>
                    <span className="pxfm-meta">{scenes.length}</span>
                  </div>
                  <div className="pxfm-scenes">
                    {scenes.map((s) => (
                      <div className="pxfm-scene" key={s.assetId}>
                        <video src={s.url} controls playsInline preload="metadata" />
                        <div className="pxfm-scene-body">
                          <span className="pxfm-scene-title">{s.durationSec ? clock(s.durationSec) : ''} {s.fromClips?.length ? `· ${s.fromClips.length} clips` : ''}</span>
                          <span className="pxfm-note">{s.prompt}</span>
                          <div>
                            <button type="button" className="pxfm-btn" data-kind="quiet" style={{ height: 30 }} onClick={() => void downloadAsset({ url: s.url, kind: 'video', title: 'film', assetId: s.assetId })}>
                              <Icon name="download" size={13} /> Download
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {viewer !== null && viewerImages[viewer] ? (
        <StageViewer images={viewerImages} index={viewer} onIndex={setViewer} onClose={() => setViewer(null)} />
      ) : null}

      {/* AGENT — the same conversation + composer as everywhere else. */}
      {agentOpen ? (
        <>
          <div role="separator" aria-orientation="vertical" title="Drag to resize" onMouseDown={startResize} className="pxs-resize shrink-0" />
          <aside className="shrink-0 flex flex-col min-h-0" style={{ width: agentW, borderLeft: '1px solid var(--a2ui-border-subtle)', background: 'var(--a2ui-bg-app)' }}>
            <div className="pxs-agent-head">
              <span className="pxs-agent-title"><Icon name="message-square" size={15} /> Agent</span>
              <button type="button" onClick={() => setAgentOpen(false)} title="Collapse the Agent">
                <Icon name="x" size={15} />
              </button>
            </div>
            {renderConversation()}
          </aside>
        </>
      ) : (
        <button type="button" className="pxs-agent-tab shrink-0" onClick={() => setAgentOpen(true)} title="Open the Agent">
          <Icon name="message-square" size={16} />
        </button>
      )}
    </div>
  );
}

export default FilmWorkspace;
