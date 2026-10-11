'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * VideoWorkspace — the Video section's IDE lens (the mock's three-panel video screen).
 *
 * Center = THE WORK. While the agent has proposed shots (or a chain is rendering) the center is the
 *          shot plan with live per-shot progress and each clip inline as it lands — the thing you
 *          wait a minute for should be the thing you are looking at. Otherwise it is a grid of the
 *          project's clips, the same results grid the Image section uses (a clip is a result).
 * Right-of-center = SCENE BUILDER (Model, Scene, Duration, Sound, Shot cards, Camera) with a
 *          floating "Render clip" button.
 * Right = AGENT (the same conversation + composer as Image — passed in as `renderConversation`).
 *
 * The sequence — clips in play order, transitions, assemble — is NOT here. It is the Film section
 * (docs/pr-plan/VIDEO-SURFACE.md); there is no room for it as a panel and it is a different job.
 * Reuses ChatView's injected panel chrome (.pxs-agent-head / .pxs-resize), so it renders inside ChatView.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../ui';
import { toastManager } from '../Toast';
import { FrameTimeline } from './FrameTimeline';
import { ChainPanel } from './ChainPanel';
import { ImageStage, type StageImage } from './ImageStage';
import { planFrames, type ShotFrame } from '../../lib/engine/shot-frames';
// Registry DATA only. video-model-agent reaches the DB (and so the sqlite adapter), which a client
// component must never pull into the bundle — MEDIA_MODELS is pure and is all the timeline needs.
import { MEDIA_MODELS } from '../../lib/engine/media-registry';
import { useChatTurnsStore, THREAD_STORAGE_KEY } from '../../store/chat-turns-store';

const CAMERA_MOVES = ['rear tracking', 'handheld', 'slow push-in', 'drone pull-back', 'whip pan'];

const CSS = `
.pxv { position: relative; flex: 1; display: flex; min-width: 0; }

/* ── THE CENTER ── */
.pxv-board { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--a2ui-bg-app); }
.pxv-board-head { display: flex; align-items: center; gap: var(--a2ui-space-3); padding: var(--a2ui-space-5) var(--a2ui-space-6) var(--a2ui-space-2); }
.pxv-label { font-size: var(--a2ui-text-xs); font-weight: var(--a2ui-font-semibold); text-transform: uppercase;
  letter-spacing: 0.05em; color: var(--a2ui-text-tertiary); }
.pxv-board-scroll { flex: 1; overflow-y: auto; padding: var(--a2ui-space-3) var(--a2ui-space-6) var(--a2ui-space-8); }
/* The shot plan gets the width a plan needs to be read, not a sidebar's. */
.pxv-plan { max-width: 880px; }
/* The clip grid is the Image grid — it brings its own layout; this just lets it fill. */
.pxv-grid { flex: 1; min-height: 0; display: flex; }

/* ── SCENE BUILDER (center) ── */
.pxv-builder { position: relative; flex-shrink: 0; display: flex; flex-direction: column; min-height: 0;
  border-left: 1px solid var(--a2ui-border-subtle); background: var(--a2ui-bg-app); }
.pxv-builder-scroll { flex: 1; overflow-y: auto; padding: var(--a2ui-space-5); display: flex; flex-direction: column; gap: var(--a2ui-space-4);
  /* Room under the last card for the floating Render button — it must never sit on a card's text. */
  padding-bottom: 88px; }
.pxv-card { border: 1px solid var(--pxc-border-subtle); border-radius: var(--a2ui-radius-lg);
  background: var(--pxc-bg-glass-frost); padding: var(--a2ui-space-4); }
.pxv-card-label { font-size: var(--a2ui-text-xs); font-weight: var(--a2ui-font-semibold); text-transform: uppercase;
  letter-spacing: 0.05em; color: var(--a2ui-text-tertiary); margin-bottom: var(--a2ui-space-3); }
.pxv-textarea { width: 100%; box-sizing: border-box; min-height: 78px; resize: vertical; padding: 10px 12px;
  border-radius: var(--a2ui-radius-md); border: 1px solid var(--a2ui-border-default); background: var(--a2ui-bg-input);
  color: var(--a2ui-text-primary); font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-md); line-height: 1.5; }
.pxv-textarea:focus { outline: none; border-color: var(--a2ui-accent); box-shadow: 0 0 0 2px var(--a2ui-accent-subtle); }
.pxv-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.pxv-chip { height: 34px; padding: 0 14px; display: inline-flex; align-items: center; gap: 6px;
  border: 1px solid var(--a2ui-border-default); border-radius: var(--a2ui-radius-full); background: none;
  color: var(--a2ui-text-secondary); font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-sm); cursor: pointer;
  transition: color var(--a2ui-transition-fast), border-color var(--a2ui-transition-fast), background var(--a2ui-transition-fast); }
.pxv-chip:hover { color: var(--a2ui-text-primary); border-color: var(--a2ui-border-strong); }
.pxv-chip[data-on="true"] { color: var(--pxs-accent-text); border-color: var(--a2ui-accent); background: var(--a2ui-accent-subtle); }
.pxv-dur { display: flex; align-items: center; gap: var(--a2ui-space-4); }
.pxv-dur-val { font-family: var(--a2ui-font-mono); font-size: var(--a2ui-text-2xl); color: var(--a2ui-text-primary);
  min-width: 52px; font-variant-numeric: tabular-nums; }
/* ONE bar: the gradient fill is the track, the range input rides on top of it and is the only thing
   you drag. A second slider under a display bar is two controls for one number. */
.pxv-dur-bar { position: relative; flex: 1; height: 18px; display: flex; align-items: center; }
.pxv-dur-track { position: absolute; left: 0; right: 0; height: 6px; border-radius: var(--a2ui-radius-full); background: var(--a2ui-bg-tertiary); overflow: hidden; pointer-events: none; }
.pxv-dur-fill { height: 100%; border-radius: inherit; background: linear-gradient(90deg, var(--pxs-brand-primary), var(--pxs-brand-secondary)); }
.pxv-dur-range { position: absolute; inset: 0; width: 100%; margin: 0; background: transparent; cursor: pointer; -webkit-appearance: none; appearance: none; }
.pxv-dur-range:focus-visible { outline: none; }
.pxv-dur-range::-webkit-slider-runnable-track { height: 18px; background: transparent; }
.pxv-dur-range::-moz-range-track { height: 18px; background: transparent; }
.pxv-dur-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 16px; height: 16px; margin-top: 1px; border-radius: 50%;
  background: var(--pxs-brand-secondary); border: 2px solid var(--a2ui-bg-primary); box-shadow: 0 0 0 1px var(--pxs-brand-secondary); }
.pxv-dur-range::-moz-range-thumb { width: 12px; height: 12px; border-radius: 50%;
  background: var(--pxs-brand-secondary); border: 2px solid var(--a2ui-bg-primary); box-shadow: 0 0 0 1px var(--pxs-brand-secondary); }
.pxv-dur-range:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 3px color-mix(in srgb, var(--pxs-brand-secondary) 45%, transparent); }
.pxv-render { position: absolute; right: var(--a2ui-space-5); bottom: var(--a2ui-space-5);
  display: inline-flex; align-items: center; gap: 8px; height: 44px; padding: 0 20px; border: none;
  border-radius: var(--a2ui-radius-lg); background: linear-gradient(135deg, var(--pxs-brand-primary), var(--pxs-brand-secondary));
  color: #fff; font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-md); font-weight: var(--a2ui-font-semibold);
  cursor: pointer; box-shadow: var(--px-btn-glow); transition: filter var(--a2ui-transition-fast); }
.pxv-render:hover { filter: brightness(1.06); }
.pxv-render:disabled { filter: saturate(0.5); cursor: default; }
/* The clip's slot exists WHILE it renders — a 1-3 minute wait with no visible home for the result
   reads as nothing happening. */
.pxv-why { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.45; margin-top: 6px; }
.pxv-chip:disabled { opacity: 0.45; cursor: not-allowed; }
.pxv-chip-sm { height: 26px; padding: 0 10px; font-size: 11px; gap: 4px; }
.pxv-also { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
.pxv-also-label { font-size: 11px; color: var(--a2ui-text-tertiary); margin-right: 2px; }
.pxv-also-note { flex-basis: 100%; font-size: 11px; color: var(--a2ui-text-tertiary); line-height: 1.4; }
`;

export interface VideoWorkspaceProps {
  renderConversation: () => React.ReactNode;
  /** The video agent's deconstruction of your brief — parts + the shot specs it chose. */
  plan?: {
    parts?: { id: string; label: string; value?: string }[];
    shot?: { durationSec?: number; resolution?: string; aspectRatio?: string; audio?: boolean } & { startFrame?: string; endFrame?: string; keyframes?: { url: string; atSec: number }[]; references?: string[] };
    modelId?: string;
    media?: string;
    /** A PROPOSED CHAIN — present when the brief is a sequence of beats the model cannot stage in
     *  one render. Takes over the panel, because approving it is a different decision from tuning
     *  a single shot: it is N renders, and it is priced and approved as one thing. */
    beats?: { prompt: string; durationSec?: number; keyframes?: { url: string; atSec: number }[]; timeline?: { atSec: number; note: string }[]; endFrame?: string }[];
  } | null;
  /** Live part values (the agent edits these as you talk to it). */
  planValues?: Record<string, string>;
}

export function VideoWorkspace({ renderConversation, plan, planValues }: VideoWorkspaceProps) {
  const [scene, setScene] = useState('');
  /**
   * Which model this shot is being built FOR. The frame timeline renders that model's real slots, so
   * the target has to be a choice rather than an assumption — an opening frame is a control on
   * Seedance and an impossibility on a text-only model, and the surface must say which.
   */
  // Routable = vetted enough to spend on. Whether an adapter + key are actually present is a SERVER
  // fact; the render call reports honestly if not, rather than the client guessing.
  const runnable = useMemo(
    () => MEDIA_MODELS.filter((m) => m.modalities.includes('video') && m.video && !m.preview && !m.needsResearch),
    [],
  );
  // Shared, not local: the agent panel plans for whatever is selected here.
  const storedModelId = useChatTurnsStore((st) => st.videoModelId);
  // The project this chain belongs to, so its clips are never orphaned.
  const threadId = useChatTurnsStore((st) => st.threadId);

  /**
   * The project's clips, for the grid. Read from the same endpoint the Film section will read —
   * one list, two views. Refetched when a render lands here or a chain job finishes.
   */
  const [projectClips, setProjectClips] = useState<StageImage[]>([]);
  const [clipsBump, setClipsBump] = useState(0);
  const clipPrompts = useRef<Map<string, string>>(new Map());
  /** Save = promote the clip to a first-class asset (retention: saved), the same act as the Image grid. */
  const saveClip = useCallback(
    async (img: StageImage): Promise<boolean> => {
      try {
        const res = await fetch('/api/assets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: img.url,
            model_label: img.modelLabel,
            kind: 'video',
            source: 'generated',
            prompt: (img.assetId && clipPrompts.current.get(img.assetId)) || undefined,
            thread_id: threadId ?? undefined,
          }),
        });
        if (!res.ok) throw new Error('save failed');
        toastManager.success('Saved to Assets');
        return true;
      } catch {
        toastManager.error('Could not save to Assets');
        return false;
      }
    },
    [threadId],
  );
  const setVideoModelId = useChatTurnsStore((st) => st.setVideoModelId);
  const modelId = storedModelId ?? runnable[0]?.id ?? '';
  /**
   * Models that render the SAME shot alongside the primary. The primary drives the builder — its
   * frame slots, its duration cap — and these each get the shot as their dialect allows. Comparing
   * models is a one-click decision here, not a script: three renders and the choice is made.
   */
  const [alsoIds, setAlsoIds] = useState<string[]>([]);
  const setModelId = setVideoModelId;
  useEffect(() => {
    // Seed the shared target on first mount, so the agent plans for the model the chips are showing
    // rather than choosing its own before the user has touched anything.
    if (!storedModelId && runnable[0]) setVideoModelId(runnable[0].id);
  }, [storedModelId, runnable, setVideoModelId]);

  /**
   * THE DECONSTRUCTION LANDS HERE. You describe the shot to the agent; it returns the target model's
   * formula filled in, plus the specs it chose. Those become the Scene builder's contents — which is
   * the whole point of having a specialist, and was previously computed and thrown away.
   *
   * It fills, it does not overwrite: once you have edited the scene yourself, a later plan does not
   * wipe your words.
   */
  const [touched, setTouched] = useState(false);

  /** Panel chrome. Persisted so a layout you set survives a reload, like the image workspace's. */
  const [builderOpen, setBuilderOpen] = useState(true);
  const [agentOpen, setAgentOpen] = useState(true);
  const [builderW, setBuilderW] = useState(460);
  const [agentW, setAgentW] = useState(360);
  const drag = useRef<{ x: number; w: number; set: (w: number) => void; min: number; max: number } | null>(null);

  const onMove = useCallback((e: MouseEvent) => {
    const d = drag.current;
    if (!d) return;
    // Both panels sit to the RIGHT of the storyboard, so dragging left widens them.
    d.set(Math.max(d.min, Math.min(d.max, d.w + (d.x - e.clientX))));
  }, []);
  const onUp = useCallback(() => {
    drag.current = null;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }, [onMove]);
  const startResize = useCallback(
    (e: React.MouseEvent, w: number, set: (w: number) => void, min: number, max: number) => {
      drag.current = { x: e.clientX, w, set, min, max };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      e.preventDefault();
    },
    [onMove, onUp],
  );
  useEffect(() => {
    if (!plan || touched) return;
    const assembled = (plan.parts ?? [])
      .map((p) => (planValues?.[p.id] ?? p.value ?? '').trim())
      .filter(Boolean)
      .join('. ');
    if (assembled) setScene(assembled);
    if (plan.shot?.durationSec) setDuration((d) => plan.shot!.durationSec ?? d);
    if (typeof plan.shot?.audio === 'boolean') setAudio(plan.shot.audio);
  }, [plan, planValues, touched]);
  const model = runnable.find((m) => m.id === modelId) ?? runnable[0];
  const framePlan = useMemo(() => (model ? planFrames(model) : null), [model]);
  const [frames, setFrames] = useState<ShotFrame[]>([]);
  // What the user pinned in the agent box (`@plate at 0:04`) comes back on the plan — put it on the
  // cards, so the builder shows the same shot the agent planned. Only when the cards are empty: a
  // card the user has already set here is theirs.
  useEffect(() => {
    const sh = plan?.shot;
    if (!sh || frames.length > 0) return;
    const next: ShotFrame[] = [];
    if (sh.startFrame) next.push({ id: 'agent-start', slot: 'start', url: sh.startFrame, atSec: 0 });
    for (const [i, k] of (sh.keyframes ?? []).entries()) next.push({ id: `agent-key-${i}`, slot: 'key', url: k.url, atSec: k.atSec });
    if (sh.endFrame) next.push({ id: 'agent-end', slot: 'end', url: sh.endFrame });
    for (const [i, r] of (sh.references ?? []).entries()) next.push({ id: `agent-ref-${i}`, slot: 'reference', url: r });
    if (next.length > 0) setFrames(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.shot?.startFrame, plan?.shot?.endFrame, plan?.shot?.keyframes, plan?.shot?.references]);
  /** The chosen model's real ceiling — the slider cannot ask for a clip it will not make. */
  const alsoModels = useMemo(() => runnable.filter((m) => alsoIds.includes(m.id) && m.id !== model?.id), [runnable, alsoIds, model?.id]);
  // The shortest cap among everyone rendering — a 20s shot sent to a 15s model is a silent clamp.
  const maxDuration = Math.min(model?.video?.maxDurationSec ?? 15, ...alsoModels.map((m) => m.video?.maxDurationSec ?? 15));

  /**
   * Generate synced audio with the picture. Defaults ON for models that make sound, because that is
   * what "video" means to a person — a silent clip is a surprise, not a default. It was not sent AT
   * ALL before this, so every render came back mute no matter what the brief asked for.
   */
  const [audio, setAudio] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [stage, setStage] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [clips, setClips] = useState<{ url: string; modelLabel: string }[]>([]);

  /**
   * Render this shot for real. The camera chips join the prompt because they ARE prompt language on
   * every model here (none takes a camera parameter), and the pinned frames become the seam's
   * startFrame / endFrame / references. Progress is surfaced on the button itself: a 75-120s render
   * with a silent button is indistinguishable from a broken one.
   */
  async function renderClip() {
    if (!scene.trim() || !model) return;
    setRendering(true);
    setStage('Sending…');
    setElapsed(0);
    const t0 = Date.now();
    const ticker = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000);
    const camera = [...moves];
    const prompt = camera.length > 0 ? `${scene.trim()} Camera: ${camera.join(', ')}.` : scene.trim();
    const { framesToRequest } = await import('../../lib/engine/shot-frames');

    try {
      const res = await fetch('/api/video-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          render_prompt: prompt,
          // The open thread, so the clip files under THIS project. Without it the route mints a
          // fresh thread per render and the sequence strip — which reads by thread — never sees
          // what was just paid for.
          thread_id: threadId ?? undefined,
          shot: {
            durationSec: duration,
            models: [model.id, ...alsoModels.map((m) => m.id)],
            fanModels: 1 + alsoModels.length,
            perModel: 1,
            audio: audio && !!model.video?.nativeAudio,
            ...framesToRequest(frames),
          },
        }),
      });
      if (!res.body) throw new Error('no stream');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let evt: { type?: string; stage?: string; url?: string; modelLabel?: string; message?: string; thread_id?: string };
          try {
            evt = JSON.parse(line);
          } catch {
            continue;
          }
          if (evt.type === 'fan_model' && evt.stage) setStage(evt.stage);
          else if (evt.type === 'clip' && evt.url) setClips((c) => [...c, { url: evt.url!, modelLabel: evt.modelLabel ?? '' }]);
          else if (evt.type === 'gen_error' && evt.message) toastManager.info(evt.message);
          // A render from a blank workspace is the project's first act: adopt the thread the route
          // created so the strip, the chat and the next render all land in the same place.
          else if (evt.type === 'done' && evt.thread_id && !threadId) {
            useChatTurnsStore.setState({ threadId: evt.thread_id });
            try { window.localStorage.setItem(THREAD_STORAGE_KEY, evt.thread_id); } catch { /* private mode */ }
          }
        }
      }
    } catch (err) {
      toastManager.info(err instanceof Error ? err.message : 'The render could not start.');
    } finally {
      clearInterval(ticker);
      setRendering(false);
      setStage('');
    }
  }
  useEffect(() => {
    if (!threadId) { setProjectClips([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/sequences/clips?thread_id=${encodeURIComponent(threadId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { clips?: { assetId: string; url: string; modelLabel?: string; createdAt?: number; prompt?: string }[] };
        if (cancelled) return;
        // Newest first — the grid reads top-down and the last render is what you came to see.
        const sorted = [...(data.clips ?? [])].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
        clipPrompts.current = new Map(sorted.map((c) => [c.assetId, c.prompt ?? '']));
        setProjectClips(sorted.map((c, i) => ({ url: c.url, modelLabel: c.modelLabel ?? 'Clip', index: i, turnId: c.assetId, assetId: c.assetId })));
      } catch {
        /* the grid simply stays as it was */
      }
    })();
    return () => { cancelled = true; };
  }, [threadId, clips.length, clipsBump]);

  const shots = plan?.beats && plan.beats.length >= 2 ? plan.beats : null;

  const [moves, setMoves] = useState<Set<string>>(new Set());
  const [duration, setDuration] = useState(6);

  const toggleMove = (m: string) =>
    setMoves((prev) => {
      const next = new Set(prev);
      if (next.has(m)) next.delete(m);
      else next.add(m);
      return next;
    });

  return (
    <div className="pxv">
      <style>{CSS}</style>

      {/* THE CENTER — the shot plan while there is one, the project's clips otherwise. */}
      <div className="pxv-board">
        <div className="pxv-board-head">
          <span className="pxv-label">{shots ? 'Shots' : 'Clips'}</span>
          {!shots && projectClips.length > 0 ? <span className="pxv-why">{projectClips.length} in this project</span> : null}
        </div>
        {shots ? (
          <div className="pxv-board-scroll">
            <div className="pxv-plan">
              <ChainPanel
                beats={shots}
                modelId={model?.id ?? plan?.modelId ?? 'seedance-2.5'}
                resolution={plan?.shot?.resolution}
                aspectRatio={plan?.shot?.aspectRatio}
                audio={audio && !!model?.video?.nativeAudio}
                threadId={threadId ?? undefined}
                // A pinned OPENING frame locks the first shot's composition — the whole sequence
                // then inherits it through the bridging frames. Distinct from a guiding reference:
                // the opening frame is literally the first frame, so a still showing the subject
                // mid-action would make the sequence begin there.
                startFrame={frames.find((f) => f.slot === 'start')?.url}
                references={frames.filter((f) => f.slot === 'reference').map((f) => f.url)}
                onJobStarted={() => setClipsBump((n) => n + 1)}
              />
            </div>
          </div>
        ) : (
          <div className="pxv-grid">
            <ImageStage
              images={projectClips}
              generating={rendering}
              onSaveAsset={saveClip}
              medium="video"
              contextLabel={rendering ? `${stage || 'Rendering'} · ${elapsed}s` : undefined}
            />
          </div>
        )}
      </div>

      {/* SCENE BUILDER */}
      {builderOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize"
          onMouseDown={(e) => startResize(e, builderW, setBuilderW, 360, 760)}
          className="pxs-resize shrink-0"
        />
      )}
      {!builderOpen && (
        <button type="button" className="pxs-agent-tab shrink-0" onClick={() => setBuilderOpen(true)} title="Open the Scene builder">
          <Icon name="sparkles" size={16} />
        </button>
      )}
      <div className="pxv-builder" style={{ width: builderW, display: builderOpen ? 'flex' : 'none' }}>
        <div className="pxs-agent-head">
          <span className="pxs-agent-title"><Icon name="sparkles" size={15} /> Scene builder</span>
          <button type="button" onClick={() => setBuilderOpen(false)} title="Collapse the Scene builder">
            <Icon name="x" size={15} />
          </button>
        </div>
        <div className="pxv-builder-scroll">
          {/* THE MODEL LEADS. It decides everything under it — the duration cap, whether sound
              exists, which frame slots the shot has — so it is chosen first and never below the fold. */}
          {runnable.length > 1 && (
            <div className="pxv-card">
              <div className="pxv-card-label">Model</div>
              <div className="pxv-chips">
                {runnable.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="pxv-chip"
                    data-on={m.id === model?.id ? 'true' : 'false'}
                    onClick={() => {
                      setModelId(m.id);
                      const cap = m.video?.maxDurationSec ?? 15;
                      setDuration((d) => Math.min(d, cap));
                    }}
                    title={`${m.video?.maxDurationSec ?? '?'}s max · ${m.video?.nativeAudio ? 'synced audio' : 'no audio'}`}
                  >
                    {m.label.split('(')[0].trim()}
                  </button>
                ))}
              </div>
              {/* COMPARE. The same shot on more models, in the same render. Each extra model is
                  another paid clip, so the row says how many are going out. */}
              <div className="pxv-also">
                <span className="pxv-also-label">Also render on</span>
                {runnable
                  .filter((m) => m.id !== model?.id)
                  .map((m) => {
                    const on = alsoIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className="pxv-chip pxv-chip-sm"
                        data-on={on ? 'true' : 'false'}
                        onClick={() => setAlsoIds((ids) => (on ? ids.filter((x) => x !== m.id) : [...ids, m.id]))}
                        title={on ? `Remove ${m.label} from this render` : `Render the same shot on ${m.label} too`}
                      >
                        <Icon name={on ? 'check' : 'plus'} size={11} /> {m.label.split('(')[0].trim()}
                      </button>
                    );
                  })}
                {alsoModels.length > 0 ? (
                  <span className="pxv-also-note">
                    {1 + alsoModels.length} clips per render · frames and length follow {model?.label.split('(')[0].trim()}
                  </span>
                ) : null}
              </div>
            </div>
          )}

          <div className="pxv-card">
            <div className="pxv-card-label">Scene</div>
            <textarea
              className="pxv-textarea"
              value={scene}
              onChange={(e) => {
                setTouched(true);
                setScene(e.target.value);
              }}
              placeholder="Two explorers cross a foreign plain, chased from behind."
            />
          </div>


          <div className="pxv-card">
            <div className="pxv-card-label">Duration</div>
            <div className="pxv-dur">
              <span className="pxv-dur-val">{duration}s</span>
              <div className="pxv-dur-bar">
                <div className="pxv-dur-track">
                  <div className="pxv-dur-fill" style={{ width: `${((duration - 2) / Math.max(1, maxDuration - 2)) * 100}%` }} />
                </div>
                <input
                  className="pxv-dur-range"
                  type="range"
                  min={2}
                  max={maxDuration}
                  value={duration}
                  aria-label="Clip duration in seconds"
                  onChange={(e) => setDuration(Number(e.target.value))}
                />
              </div>
            </div>
          </div>

          <div className="pxv-card">
            <div className="pxv-card-label">Sound</div>
            <div className="pxv-chips">
              <button
                type="button"
                className="pxv-chip"
                data-on={audio && !!model?.video?.nativeAudio ? 'true' : 'false'}
                disabled={!model?.video?.nativeAudio}
                onClick={() => setAudio((a) => !a)}
                title={
                  model?.video?.nativeAudio
                    ? 'Generate engine, ambience and effects in the same pass as the picture'
                    : `${model?.label ?? 'This model'} renders picture only`
                }
              >
                <Icon name={audio && model?.video?.nativeAudio ? 'check' : 'plus'} size={13} /> Synced audio
              </button>
            </div>
            {!model?.video?.nativeAudio && (
              <div className="pxv-why">{model?.label} renders picture only — pick a model with audio for sound.</div>
            )}
          </div>

          {framePlan && (
            <div className="pxv-card">
              <FrameTimeline
                plan={framePlan}
                frames={frames}
                durationSec={duration}
                onChange={setFrames}
              />
            </div>
          )}

          <div className="pxv-card">
            <div className="pxv-card-label">Camera &amp; motion</div>
            <div className="pxv-chips">
              {CAMERA_MOVES.map((m) => (
                <button key={m} type="button" className="pxv-chip" data-on={moves.has(m) ? 'true' : 'false'} onClick={() => toggleMove(m)}>
                  <Icon name={moves.has(m) ? 'check' : 'plus'} size={13} /> {m}
                </button>
              ))}
            </div>
          </div>

        </div>

        <button
          type="button"
          className="pxv-render"
          disabled={rendering || !scene.trim()}
          onClick={() => void renderClip()}
        >
          <Icon name="sparkles" size={16} /> {rendering ? `${stage || 'Rendering'} · ${elapsed}s` : 'Render clip'}
        </button>
      </div>

      {/* AGENT — the same conversation + composer as Image. */}
      <div role="separator" aria-orientation="vertical" className="pxs-resize shrink-0" />
      {agentOpen ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            title="Drag to resize"
            onMouseDown={(e) => startResize(e, agentW, setAgentW, 300, 640)}
            className="pxs-resize shrink-0"
          />
          <aside
            className="shrink-0 flex flex-col min-h-0"
            style={{ width: agentW, borderLeft: '1px solid var(--a2ui-border-subtle)', background: 'var(--a2ui-bg-app)' }}
          >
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

export default VideoWorkspace;
