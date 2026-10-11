'use client';

/* ─────────────────────────────────────────────────────────────────────────────
 * VideoWorkspace — the Video section: ONE clip at a time.
 *
 * Center = THE CANVAS, two views (Clips is the default):
 *   Clips  — the project's rendered clips as a grid (the Image results grid; a clip is a result).
 *   Editor — the video editor. IMAGES ANCHOR THE VIDEO: a row of stills the piece must pass
 *            through, and each gap between two is one clip (start frame → end frame, the words say
 *            what happens between). Render the row and the clips chain into one continuous piece.
 *            This is how AI video is actually made; the agent fills it from a brief for anyone who
 *            would rather not type.
 * Right-of-center = THE PANEL, a short form in the order the decisions are made:
 *   Model (with its audio switch) → Duration → Prompt (agent-written, editable) → References (with
 *   a role) → Camera (framing). Nothing about MOTION lives here — motion is per segment, on the canvas.
 * Right = AGENT (the same conversation + composer as everywhere else).
 *
 * A VIDEO IS ONE CONTINUOUS PIECE — anchored shots in one scene are still one video and render
 * here, chained. Film is for STITCHING distinct videos. The only signal toward Film is length: a
 * plan that runs long as one piece gets a note, never a redirect (docs/pr-plan/VIDEO-SURFACE.md).
 *
 * Reuses ChatView's injected panel chrome (.pxs-agent-head / .pxs-resize), so it renders inside ChatView.
 * ───────────────────────────────────────────────────────────────────────────── */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../ui';
import { toastManager } from '../Toast';
import { AnchorEditor, type Anchor, type Gap } from './AnchorEditor';
import { ImageStage, type StageImage } from './ImageStage';
import { planFrames, framesToRequest, type ShotFrame } from '../../lib/engine/shot-frames';
// The registry is static data: a client component must never pull the agents into the bundle —
// MEDIA_MODELS is pure and is all the canvas needs.
import { MEDIA_MODELS } from '../../lib/engine/media-registry';
import { useChatTurnsStore, THREAD_STORAGE_KEY } from '../../store/chat-turns-store';
import { ChainPanel } from './ChainPanel';

/** Framing — where the camera IS. Motion (how it moves) is written per segment on the canvas. */
const FRAMINGS = ['side profile', 'front three-quarter', 'rear three-quarter', 'low angle', 'high angle', 'wide', 'medium', 'close-up', 'drone / aerial', 'POV'];

/** What a reference is FOR. Said to the model in words, since none here takes a role parameter. */
const REF_ROLES: { id: string; label: string }[] = [
  { id: 'character', label: 'Character' },
  { id: 'style', label: 'Style' },
  { id: 'scene', label: 'Scene' },
  { id: 'object', label: 'Object' },
];

const CSS = `
.pxv { position: relative; flex: 1; display: flex; min-width: 0; }

/* ── THE CANVAS ── */
.pxv-board { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--a2ui-bg-app); }
.pxv-board-head { display: flex; align-items: center; gap: var(--a2ui-space-3); padding: var(--a2ui-space-5) var(--a2ui-space-6) var(--a2ui-space-2); }
.pxv-label { font-size: var(--a2ui-text-xs); font-weight: var(--a2ui-font-semibold); text-transform: uppercase;
  letter-spacing: 0.05em; color: var(--a2ui-text-tertiary); }
.pxv-board-scroll { flex: 1; overflow-y: auto; padding: var(--a2ui-space-3) var(--a2ui-space-6) var(--a2ui-space-8); }
.pxv-grid { flex: 1; min-height: 0; display: flex; }
/* The view pills — the same two-lens idea as the Image grid's. */
.pxv-views { display: inline-flex; gap: 2px; padding: 2px; border-radius: var(--a2ui-radius-md); background: var(--a2ui-bg-secondary); border: 1px solid var(--pxs-border-subtle, var(--a2ui-border)); }
.pxv-view { height: 26px; padding: 0 10px; border: none; border-radius: 6px; background: none; color: var(--a2ui-text-tertiary);
  font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-xs); font-weight: var(--a2ui-font-medium); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.pxv-view[data-on="true"] { background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); }
/* A sequence plan that landed in Video: say where it lives, offer the way there. */
.pxv-notice { display: flex; align-items: center; gap: var(--a2ui-space-3); margin: 0 var(--a2ui-space-6) var(--a2ui-space-3); padding: var(--a2ui-space-3) var(--a2ui-space-4);
  border-radius: var(--a2ui-radius-md); background: var(--a2ui-bg-secondary); border: 1px solid var(--a2ui-accent); font-size: var(--a2ui-text-sm); color: var(--a2ui-text-primary); }
.pxv-notice span { flex: 1; }

/* ── THE PANEL ── */
.pxv-builder { position: relative; flex-shrink: 0; display: flex; flex-direction: column; min-height: 0;
  background: var(--a2ui-bg-app); border-left: 1px solid var(--a2ui-border-subtle); }
.pxv-builder-scroll { flex: 1; overflow-y: auto; padding: var(--a2ui-space-5); display: flex; flex-direction: column; gap: var(--a2ui-space-4);
  /* Room under the last card for the floating Render button — it must never sit on a card's text. */
  padding-bottom: 88px; }
.pxv-card { border-radius: var(--a2ui-radius-lg); padding: var(--a2ui-space-4); background: var(--a2ui-bg-secondary);
  box-shadow: 0 0 0 1px var(--pxs-border-subtle); display: flex; flex-direction: column; gap: var(--a2ui-space-3); }
.pxv-card-label { font-size: var(--a2ui-text-xs); font-weight: var(--a2ui-font-semibold); text-transform: uppercase;
  letter-spacing: 0.05em; color: var(--a2ui-text-tertiary); display: flex; align-items: center; gap: 8px; }
.pxv-card-hint { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); text-transform: none; letter-spacing: 0; font-weight: 400; margin-left: auto; }
.pxv-textarea { width: 100%; min-height: 96px; resize: vertical; padding: var(--a2ui-space-3); border-radius: var(--a2ui-radius-md);
  background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle);
  font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-sm); line-height: 1.5; }
.pxv-textarea:focus { outline: none; border-color: var(--a2ui-accent); }
.pxv-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.pxv-chip { height: 34px; padding: 0 14px; display: inline-flex; align-items: center; gap: 6px;
  border-radius: var(--a2ui-radius-full, 999px); border: 1px solid var(--pxs-border-subtle); background: var(--a2ui-bg-tertiary);
  color: var(--a2ui-text-secondary); font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-sm); cursor: pointer;
  transition: color var(--a2ui-transition-fast), border-color var(--a2ui-transition-fast), background var(--a2ui-transition-fast); }
.pxv-chip:hover { color: var(--a2ui-text-primary); border-color: var(--a2ui-border-strong); }
.pxv-chip[data-on="true"] { color: var(--pxs-accent-text); border-color: var(--a2ui-accent); background: var(--a2ui-accent-subtle); }
.pxv-chip:disabled { opacity: 0.45; cursor: not-allowed; }
.pxv-why { font-size: var(--a2ui-text-xs); color: var(--a2ui-text-tertiary); line-height: 1.5; }

/* Audio — one line at the foot of the Model card: a label and a switch. */
.pxv-audio { display: flex; align-items: center; gap: 10px; padding-top: var(--a2ui-space-3); border-top: 1px solid var(--pxs-border-subtle); font-size: var(--a2ui-text-sm); color: var(--a2ui-text-secondary); }
.pxv-audio .pxv-why { margin-left: auto; text-align: right; }
.pxv-switch { position: relative; width: 34px; height: 20px; border-radius: 999px; border: none; cursor: pointer; background: var(--a2ui-bg-tertiary); box-shadow: inset 0 0 0 1px var(--pxs-border-subtle); transition: background .15s ease; padding: 0; }
.pxv-switch::after { content: ''; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--a2ui-text-tertiary); transition: transform .15s ease, background .15s ease; }
.pxv-switch[data-on="true"] { background: var(--pxs-brand-secondary); box-shadow: none; }
.pxv-switch[data-on="true"]::after { transform: translateX(14px); background: #fff; }
.pxv-switch:disabled { opacity: 0.4; cursor: not-allowed; }

/* Duration — ONE bar: the gradient fill is the track, the range input rides on top and is the only thing you drag. */
.pxv-dur { display: flex; align-items: center; gap: var(--a2ui-space-4); }
.pxv-dur-val { font-family: var(--a2ui-font-mono); font-size: var(--a2ui-text-2xl); color: var(--a2ui-text-primary); font-variant-numeric: tabular-nums; min-width: 2.6em; }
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

/* References — the tray, each with what it is FOR. */
.pxv-refs { display: flex; flex-wrap: wrap; gap: var(--a2ui-space-3); }
.pxv-ref { width: 112px; display: flex; flex-direction: column; gap: 6px; }
.pxv-ref-img { position: relative; aspect-ratio: 1; border-radius: var(--a2ui-radius-md); overflow: hidden; border: 1px solid var(--pxs-border-subtle); background: var(--a2ui-bg-tertiary); }
.pxv-ref-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pxv-ref-x { position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; border: none; border-radius: 999px; background: rgba(0,0,0,0.65); color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.pxv-ref select { width: 100%; padding: 4px 6px; border-radius: 6px; font: inherit; font-size: 11px; background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle); }
.pxv-ref-add { width: 112px; aspect-ratio: 1; border-radius: var(--a2ui-radius-md); border: 1px dashed var(--a2ui-border-default); background: none; color: var(--a2ui-text-tertiary);
  cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; font-family: var(--a2ui-font-family); font-size: var(--a2ui-text-xs); }
.pxv-ref-add:hover:not(:disabled) { border-color: var(--a2ui-accent); color: var(--a2ui-text-primary); }
.pxv-ref-add:disabled { opacity: 0.4; cursor: not-allowed; }
.pxv-input { width: 100%; padding: 8px 10px; border-radius: var(--a2ui-radius-md); font: inherit; font-size: var(--a2ui-text-sm); background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle); }
.pxv-input:focus { outline: none; border-color: var(--a2ui-accent); }

.pxv-render { position: absolute; right: var(--a2ui-space-5); bottom: var(--a2ui-space-5);
  height: 44px; padding: 0 20px; border: none; border-radius: var(--a2ui-radius-lg); cursor: pointer;
  display: inline-flex; align-items: center; gap: 8px; color: #fff; font-family: var(--a2ui-font-family);
  font-size: var(--a2ui-text-sm); font-weight: var(--a2ui-font-semibold);
  background: linear-gradient(135deg, var(--pxs-brand-primary), var(--pxs-brand-secondary)); box-shadow: 0 8px 24px rgba(0,0,0,0.35); }
.pxv-render:hover { filter: brightness(1.06); }
.pxv-render:disabled { filter: saturate(0.5); cursor: default; }
`;

export interface VideoWorkspaceProps {
  renderConversation: () => React.ReactNode;
  /** The video agent's deconstruction of your brief — parts + the shot specs it chose. */
  plan?: {
    parts?: { id: string; label: string; value?: string }[];
    shot?: { durationSec?: number; resolution?: string; aspectRatio?: string; audio?: boolean } & {
      startFrame?: string;
      endFrame?: string;
      keyframes?: { url: string; atSec: number }[];
      references?: string[];
    };
    modelId?: string;
    media?: string;
    /** A SEQUENCE — present when the brief is several shots in order. That is Film's work, not Video's. */
    beats?: { prompt: string; durationSec?: number; keyframes?: { url: string; atSec: number }[]; timeline?: { atSec: number; note: string }[]; endFrame?: string; startFrame?: string }[];
  } | null;
  /** Live part values (the agent edits these as you talk to it). */
  planValues?: Record<string, string>;
}

const VIEW_KEY = 'pxs-video-view';

export function VideoWorkspace({ renderConversation, plan, planValues }: VideoWorkspaceProps) {
  // ── Model ─────────────────────────────────────────────────────────────────────────────────────
  // Routable = vetted enough to spend on. Whether an adapter + key are present is a SERVER fact; the
  // render call reports honestly if not.
  const runnable = useMemo(
    () => MEDIA_MODELS.filter((m) => m.modalities.includes('video') && m.video && !m.preview && !m.needsResearch),
    [],
  );
  // Shared, not local: the agent plans for whatever is selected here. ONE model — video is priced
  // per second and a comparison fan belongs to a deliberate decision, not a default.
  const storedModelId = useChatTurnsStore((st) => st.videoModelId);
  const setVideoModelId = useChatTurnsStore((st) => st.setVideoModelId);
  const setActiveMedium = useChatTurnsStore((st) => st.setActiveMedium);
  const threadId = useChatTurnsStore((st) => st.threadId);
  const modelId = storedModelId ?? runnable[0]?.id ?? '';
  useEffect(() => {
    if (!storedModelId && runnable[0]) setVideoModelId(runnable[0].id);
  }, [storedModelId, runnable, setVideoModelId]);
  const model = runnable.find((m) => m.id === modelId) ?? runnable[0];
  const framePlan = useMemo(() => (model ? planFrames(model) : null), [model]);
  const maxDuration = model?.video?.maxDurationSec ?? 15;

  // ── The shot ──────────────────────────────────────────────────────────────────────────────────
  const [scene, setScene] = useState('');
  const [touched, setTouched] = useState(false);
  const [duration, setDuration] = useState(6);
  const [audio, setAudio] = useState(true);
  const [frames, setFrames] = useState<ShotFrame[]>([]);
  /** The editor: images that anchor the video, and what happens between each pair. */
  const [anchors, setAnchors] = useState<Anchor[]>([]);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const endOffer = framePlan?.offers.find((o) => o.slot === 'end');
  /** What each reference is FOR, by frame id. */
  const [refRoles, setRefRoles] = useState<Record<string, string>>({});
  const [framing, setFraming] = useState('');
  const [framingText, setFramingText] = useState('');

  /**
   * THE DECONSTRUCTION LANDS HERE. The agent returns the model's formula filled in plus the specs it
   * chose — those become the panel's contents. It fills, it does not overwrite: once you have edited
   * the prompt yourself, a later plan does not wipe your words.
   */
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

  // What the user pinned in the agent box (`@plate at 0:04`) comes back on the plan — put it on the
  // cards, so the canvas shows the shot the agent planned. Only when the cards are empty: a card the
  // user has already set here is theirs.
  useEffect(() => {
    const sh = plan?.shot;
    if (!sh || frames.length > 0) return;
    const next: ShotFrame[] = [];
    for (const [i, r] of (sh.references ?? []).entries()) next.push({ id: `agent-ref-${i}`, slot: 'reference', url: r });
    if (next.length > 0) setFrames(next);
    // An ANCHORED plan from the agent fills the editor: the stills in order, a gap per shot.
    const planned = plan?.beats ?? [];
    if (anchors.length === 0 && planned.length >= 1 && planned.every((b) => b.startFrame)) {
      const urls: string[] = [];
      for (const b of planned) { if (b.startFrame && urls[urls.length - 1] !== b.startFrame) urls.push(b.startFrame); if (b.endFrame && urls[urls.length - 1] !== b.endFrame) urls.push(b.endFrame); }
      setAnchors(urls.map((u, i) => ({ id: `agent-anchor-${i}`, url: u })));
      setGaps(planned.map((b) => ({ prompt: b.prompt, durationSec: Math.max(2, Math.round(b.durationSec ?? 5)) })));
      setView('editor');
      return;
    }
    // The pinned stills become the editor's anchors, in time order.
    if (anchors.length === 0) {
      const pinned = [
        ...(sh.startFrame ? [{ at: 0, url: sh.startFrame }] : []),
        ...(sh.keyframes ?? []).map((k) => ({ at: k.atSec, url: k.url })),
        ...(sh.endFrame ? [{ at: Number.MAX_SAFE_INTEGER, url: sh.endFrame }] : []),
      ].sort((a, b) => a.at - b.at);
      if (pinned.length > 0) {
        setAnchors(pinned.map((p, i) => ({ id: `agent-anchor-${i}`, url: p.url })));
        if (pinned.length >= 2) setView('editor');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.shot?.startFrame, plan?.shot?.endFrame, plan?.shot?.keyframes, plan?.shot?.references, plan?.beats]);

  const references = frames.filter((f) => f.slot === 'reference');
  const refOffer = framePlan?.offers.find((o) => o.slot === 'reference');
  const refFileRef = useRef<HTMLInputElement | null>(null);
  const addReferences = (files: FileList | null) => {
    if (!files || !refOffer) return;
    const room = refOffer.capacity - references.length;
    Array.from(files).slice(0, Math.max(0, room)).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const url = typeof reader.result === 'string' ? reader.result : '';
        if (!url) return;
        const id = `ref-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        setFrames((prev) => [...prev, { id, slot: 'reference', url }]);
      };
      reader.readAsDataURL(file);
    });
  };

  // ── Render ────────────────────────────────────────────────────────────────────────────────────
  const [rendering, setRendering] = useState(false);
  const [stage, setStage] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [clips, setClips] = useState<{ url: string; modelLabel: string }[]>([]);

  /**
   * The prompt the model gets: the scene, the framing, what each reference is for. The camera moves
   * per segment and the words on each card travel as a timecoded script; the pinned frames become
   * the request's startFrame / keyframes / endFrame / references.
   */
  const composeRequest = () => {
    const framingWords = [framing, framingText.trim()].filter(Boolean).join(', ');
    const roleWords = references
      .map((r, i) => (refRoles[r.id ?? ''] ? `@Image${i + 1} is the ${refRoles[r.id ?? '']}` : ''))
      .filter(Boolean)
      .join('; ');
    const prompt = [scene.trim(), framingWords ? `Camera: ${framingWords}.` : '', roleWords ? `References: ${roleWords}.` : ''].filter(Boolean).join(' ');
    const req = framesToRequest(frames);
    return { prompt, shot: req, framingWords, roleWords };
  };

  /**
   * THE EDITOR RENDERS AS A CHAIN. Each gap is one shot: it opens on its anchor and lands on the
   * next, with its own words and length. The job outlives this request; the clips land in the grid
   * as they finish and the sequence goes to Film.
   */
  async function renderAnchored() {
    if (!model || anchors.length < 2) return;
    const { framingWords, roleWords } = composeRequest();
    const tail = [scene.trim(), framingWords ? `Camera: ${framingWords}.` : '', roleWords ? `References: ${roleWords}.` : ''].filter(Boolean).join(' ');
    const beats = gaps.slice(0, anchors.length - 1).map((g, i) => ({
      prompt: [g.prompt.trim(), tail].filter(Boolean).join(' ') || tail || `From image ${i + 1} to image ${i + 2}.`,
      durationSec: g.durationSec,
      startFrame: anchors[i]!.url,
      ...(endOffer && endOffer.capacity > 0 ? { endFrame: anchors[i + 1]!.url } : {}),
    }));
    setRendering(true);
    setStage('Starting…');
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          beats,
          modelId: model.id,
          audio: audio && !!model.video?.nativeAudio,
          references: references.map((r) => r.url),
          thread_id: threadId ?? undefined,
        }),
      });
      const data = (await res.json()) as { jobId?: string; error?: string; threadId?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const jobId = data.jobId;
      if (data.threadId && !threadId) {
        useChatTurnsStore.setState({ threadId: data.threadId });
        try { window.localStorage.setItem(THREAD_STORAGE_KEY, data.threadId); } catch { /* private mode */ }
      }
      toastManager.success(`Rendering ${beats.length} ${beats.length === 1 ? 'clip' : 'clips'} — they land in Clips as they finish`);
      setView('clips');
      // Watch the job: refresh the grid as each clip lands; stop when it settles.
      if (jobId) {
        const poll = async () => {
          try {
            const r = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' });
            const j = (await r.json()) as { status?: string; progress?: { stage?: string }; clips?: unknown[] };
            setStage(j.progress?.stage ?? '');
            setClips((c) => (j.clips && j.clips.length !== c.length ? Array.from({ length: j.clips!.length }, () => ({ url: '', modelLabel: '' })) : c));
            if (j.status === 'running' || j.status === 'queued') setTimeout(poll, 3000);
            else { setRendering(false); setStage(''); }
          } catch { setTimeout(poll, 5000); }
        };
        void poll();
      } else { setRendering(false); setStage(''); }
    } catch (err) {
      toastManager.info(err instanceof Error ? err.message : 'The render could not start.');
      setRendering(false);
      setStage('');
    }
  }

  async function renderClip() {
    if (!scene.trim() || !model) return;
    setRendering(true);
    setStage('Sending…');
    setElapsed(0);
    const t0 = Date.now();
    const ticker = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000);
    const { prompt, shot } = composeRequest();
    try {
      const res = await fetch('/api/video-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          render_prompt: prompt,
          // The open thread, so the clip files under THIS project.
          thread_id: threadId ?? undefined,
          shot: {
            durationSec: duration,
            models: [model.id],
            fanModels: 1,
            perModel: 1,
            audio: audio && !!model.video?.nativeAudio,
            ...shot,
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
          try { evt = JSON.parse(line); } catch { continue; }
          if (evt.type === 'fan_model' && evt.stage) setStage(evt.stage);
          else if (evt.type === 'clip' && evt.url) setClips((c) => [...c, { url: evt.url!, modelLabel: evt.modelLabel ?? '' }]);
          else if (evt.type === 'gen_error' && evt.message) toastManager.info(evt.message);
          // A render from a blank workspace is the project's first act: adopt the thread the route
          // created so the grid, the chat and the next render all land in the same place.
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

  // ── The canvas ────────────────────────────────────────────────────────────────────────────────
  const [view, setView] = useState<'clips' | 'editor'>('clips');
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(VIEW_KEY);
      if (v === 'clips' || v === 'editor') setView(v);
    } catch { /* private mode */ }
  }, []);
  const chooseView = (v: 'clips' | 'editor') => {
    setView(v);
    try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ }
  };

  const [projectClips, setProjectClips] = useState<StageImage[]>([]);
  const clipPrompts = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!threadId) { setProjectClips([]); return; }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/sequences/clips?thread_id=${encodeURIComponent(threadId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { clips?: { assetId: string; url: string; modelLabel?: string; createdAt?: number; prompt?: string }[] };
        if (cancelled) return;
        const sorted = [...(data.clips ?? [])].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
        clipPrompts.current = new Map(sorted.map((c) => [c.assetId, c.prompt ?? '']));
        setProjectClips(sorted.map((c, i) => ({ url: c.url, modelLabel: c.modelLabel ?? 'Clip', index: i, turnId: c.assetId, assetId: c.assetId })));
      } catch { /* the grid simply stays as it was */ }
    })();
    return () => { cancelled = true; };
  }, [threadId, clips.length]);

  /** Save = promote the clip to a first-class asset, the same act as the Image grid. */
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

  // Shots the agent planned WITHOUT anchors render here as a chain. Anchored ones went to the editor.
  const plannedShots = plan?.beats && plan.beats.length >= 2 && !plan.beats.every((b) => b.startFrame) ? plan.beats : null;
  const plannedSec = (plan?.beats ?? []).reduce((t, b) => t + (b.durationSec ?? 5), 0);
  // Long for ONE piece — the honest signal toward Film. A note, never a redirect.
  const runsLong = plannedSec > 30 || (anchors.length >= 2 && gaps.slice(0, anchors.length - 1).reduce((t, g) => t + g.durationSec, 0) > 30);

  // ── Panel chrome ──────────────────────────────────────────────────────────────────────────────
  const [builderOpen, setBuilderOpen] = useState(true);
  const [agentOpen, setAgentOpen] = useState(true);
  const [builderW, setBuilderW] = useState(420);
  const [agentW, setAgentW] = useState(360);
  const drag = useRef<{ x: number; w: number; set: (w: number) => void; min: number; max: number } | null>(null);
  const onMove = useCallback((e: MouseEvent) => {
    const d = drag.current;
    if (!d) return;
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
  useEffect(() => () => onUp(), [onUp]);

  return (
    <div className="pxv">
      <style>{CSS}</style>
      <input ref={refFileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addReferences(e.target.files); e.target.value = ''; }} />

      {/* THE CANVAS */}
      <div className="pxv-board">
        <div className="pxv-board-head">
          <span className="pxv-label">{view === 'editor' ? 'Editor' : 'Clips'}</span>
          {view === 'clips' && projectClips.length > 0 ? <span className="pxv-why">{projectClips.length} in this project</span> : null}
          {view === 'editor' ? <span className="pxv-why">images anchor the video · each gap is one clip</span> : null}
          <span style={{ flex: 1 }} />
          <div className="pxv-views" role="tablist" aria-label="Canvas view">
            <button type="button" className="pxv-view" role="tab" aria-selected={view === 'clips'} data-on={view === 'clips' ? 'true' : 'false'} onClick={() => chooseView('clips')}>
              <Icon name="grid" size={12} /> Clips{projectClips.length ? ` · ${projectClips.length}` : ''}
            </button>
            <button type="button" className="pxv-view" role="tab" aria-selected={view === 'editor'} data-on={view === 'editor' ? 'true' : 'false'} onClick={() => chooseView('editor')}>
              <Icon name="sparkles" size={12} /> Editor{anchors.length ? ` · ${anchors.length}` : ''}
            </button>
          </div>
        </div>

        {runsLong ? (
          <div className="pxv-notice">
            <Icon name="info" size={15} />
            <span>This runs past 30 seconds as one piece. Long videos drift — consider making it as shorter videos and joining them in Film.</span>
            <button type="button" className="pxv-chip" onClick={() => setActiveMedium('film')}>
              Film <Icon name="arrow-right" size={13} />
            </button>
          </div>
        ) : null}

        {plannedShots ? (
          <div className="pxv-board-scroll">
            <div style={{ maxWidth: 880 }}>
              <ChainPanel
                beats={plannedShots}
                modelId={model?.id ?? plan?.modelId ?? 'seedance-2.5'}
                resolution={plan?.shot?.resolution}
                aspectRatio={plan?.shot?.aspectRatio}
                audio={audio && !!model?.video?.nativeAudio}
                threadId={threadId ?? undefined}
                startFrame={plan?.shot?.startFrame}
                references={references.map((r) => r.url)}
                onClip={() => setClips((c) => [...c, { url: '', modelLabel: '' }])}
              />
            </div>
          </div>
        ) : view === 'editor' ? (
          <div className="pxv-board-scroll">
            <AnchorEditor
              anchors={anchors}
              gaps={gaps}
              onChange={(a, g) => { setAnchors(a); setGaps(g); }}
              maxDurationSec={maxDuration}
              endFrameSupported={!!endOffer && endOffer.capacity > 0}
              endFrameWhy={endOffer?.unavailable}
            />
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

      {/* THE PANEL */}
      {builderOpen && (
        <div role="separator" aria-orientation="vertical" title="Drag to resize" onMouseDown={(e) => startResize(e, builderW, setBuilderW, 340, 640)} className="pxs-resize shrink-0" />
      )}
      {!builderOpen && (
        <button type="button" className="pxs-agent-tab shrink-0" onClick={() => setBuilderOpen(true)} title="Open the shot panel">
          <Icon name="sparkles" size={16} />
        </button>
      )}
      <div className="pxv-builder" style={{ width: builderW, display: builderOpen ? 'flex' : 'none' }}>
        <div className="pxs-agent-head">
          <span className="pxs-agent-title"><Icon name="sparkles" size={15} /> Shot</span>
          <button type="button" onClick={() => setBuilderOpen(false)} title="Collapse">
            <Icon name="x" size={15} />
          </button>
        </div>
        <div className="pxv-builder-scroll">
          {/* MODEL — leads, because it decides everything under it. Audio is its last line. */}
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
                    setVideoModelId(m.id);
                    const cap = m.video?.maxDurationSec ?? 15;
                    setDuration((d) => Math.min(d, cap));
                  }}
                  title={`${m.video?.maxDurationSec ?? '?'}s max · ${m.video?.nativeAudio ? 'synced audio' : 'no audio'}`}
                >
                  {m.label.split('(')[0].trim()}
                </button>
              ))}
            </div>
            <div className="pxv-audio">
              <button
                type="button"
                className="pxv-switch"
                role="switch"
                aria-checked={audio && !!model?.video?.nativeAudio}
                data-on={audio && !!model?.video?.nativeAudio ? 'true' : 'false'}
                disabled={!model?.video?.nativeAudio}
                onClick={() => setAudio((a) => !a)}
                aria-label="Audio"
              />
              <span>Audio</span>
              {!model?.video?.nativeAudio ? <span className="pxv-why">{model?.label.split('(')[0].trim()} renders picture only</span> : null}
            </div>
          </div>

          {/* DURATION */}
          <div className="pxv-card">
            <div className="pxv-card-label">Duration <span className="pxv-card-hint">{anchors.length >= 2 ? 'set per clip in the editor' : `up to ${maxDuration}s on this model`}</span></div>
            {anchors.length >= 2 ? (
              // Anchored: the length is the SUM of the clips, each set in the editor. A slider here
              // would be a second control for the same number, pointing at nothing.
              <div className="pxv-dur">
                <span className="pxv-dur-val">{gaps.slice(0, anchors.length - 1).reduce((t, g) => t + g.durationSec, 0)}s</span>
                <span className="pxv-why">{gaps.slice(0, anchors.length - 1).map((g) => `${g.durationSec}s`).join(' + ')} · {anchors.length - 1} {anchors.length - 1 === 1 ? 'clip' : 'clips'}</span>
              </div>
            ) : (
            <div className="pxv-dur">
              <span className="pxv-dur-val">{duration}s</span>
              <div className="pxv-dur-bar">
                <div className="pxv-dur-track">
                  <div className="pxv-dur-fill" style={{ width: `${((duration - 2) / Math.max(1, maxDuration - 2)) * 100}%` }} />
                </div>
                <input className="pxv-dur-range" type="range" min={2} max={maxDuration} value={duration} aria-label="Clip duration in seconds" onChange={(e) => setDuration(Number(e.target.value))} />
              </div>
            </div>
            )}
          </div>

          {/* PROMPT — written by the agent from the brief; yours to edit. */}
          <div className="pxv-card">
            <div className="pxv-card-label">Prompt <span className="pxv-card-hint">{plan && !touched ? 'written by the agent' : 'the shot in words'}</span></div>
            <textarea
              className="pxv-textarea"
              value={scene}
              onChange={(e) => { setScene(e.target.value); setTouched(true); }}
              placeholder="Describe the shot to the agent and it writes this — or write it yourself."
            />
          </div>

          {/* REFERENCES — the images that hold across the WHOLE shot, each with what it is for. */}
          <div className="pxv-card">
            <div className="pxv-card-label">References <span className="pxv-card-hint">{references.length}/{refOffer?.capacity ?? 0}</span></div>
            <div className="pxv-refs">
              {references.map((r, i) => (
                <div className="pxv-ref" key={r.id ?? i}>
                  <div className="pxv-ref-img">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.url} alt={`reference ${i + 1}`} />
                    <button type="button" className="pxv-ref-x" aria-label="Remove reference" onClick={() => setFrames((prev) => prev.filter((f) => f !== r))}>
                      <Icon name="x" size={11} />
                    </button>
                  </div>
                  <select value={refRoles[r.id ?? ''] ?? ''} onChange={(e) => setRefRoles((m) => ({ ...m, [r.id ?? '']: e.target.value }))} aria-label={`What reference ${i + 1} is for`}>
                    <option value="">What is it for?</option>
                    {REF_ROLES.map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
                  </select>
                </div>
              ))}
              <button
                type="button"
                className="pxv-ref-add"
                disabled={!refOffer || references.length >= refOffer.capacity}
                title={!refOffer || refOffer.capacity === 0 ? refOffer?.unavailable ?? 'No references on this model' : refOffer.hint}
                onClick={() => refFileRef.current?.click()}
              >
                <Icon name="plus" size={16} />
                <span>Add</span>
              </button>
            </div>
            <div className="pxv-why">
              {!refOffer || refOffer.capacity === 0
                ? refOffer?.unavailable ?? 'This model takes no reference images.'
                : 'A character, a style, a scene, an object — held across the whole shot. An image the video must pass THROUGH is an anchor, in the editor.'}
            </div>
          </div>

          {/* CAMERA — framing. How it MOVES is per segment, on the canvas. */}
          <div className="pxv-card">
            <div className="pxv-card-label">Camera <span className="pxv-card-hint">framing · moves are on the canvas</span></div>
            <div className="pxv-chips">
              {FRAMINGS.map((f) => (
                <button key={f} type="button" className="pxv-chip" data-on={framing === f ? 'true' : 'false'} onClick={() => setFraming((cur) => (cur === f ? '' : f))}>
                  {f}
                </button>
              ))}
            </div>
            <input className="pxv-input" value={framingText} onChange={(e) => setFramingText(e.target.value)} placeholder="Lens, height, distance — anything else about where the camera is" />
          </div>
        </div>

        {anchors.length >= 2 ? (
          <button type="button" className="pxv-render" disabled={rendering} onClick={() => void renderAnchored()} title="Each gap between two images renders as one clip, then they chain">
            <Icon name="sparkles" size={16} /> {rendering ? `${stage || 'Rendering'}` : `Render ${anchors.length - 1} ${anchors.length - 1 === 1 ? 'clip' : 'clips'}`}
          </button>
        ) : (
          <button type="button" className="pxv-render" disabled={rendering || !scene.trim()} onClick={() => void renderClip()}>
            <Icon name="sparkles" size={16} /> {rendering ? `${stage || 'Rendering'} · ${elapsed}s` : 'Render clip'}
          </button>
        )}
      </div>

      {/* AGENT — the same conversation + composer as everywhere else. */}
      {agentOpen ? (
        <>
          <div role="separator" aria-orientation="vertical" title="Drag to resize" onMouseDown={(e) => startResize(e, agentW, setAgentW, 300, 640)} className="pxs-resize shrink-0" />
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

export default VideoWorkspace;
