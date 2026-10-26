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

/* ── RENDERING — a tile per clip the moment Render is pressed. ── */
.pxv-pending { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--a2ui-space-4); padding: var(--a2ui-space-2) var(--a2ui-space-6) var(--a2ui-space-4); }
.pxv-ptile { position: relative; aspect-ratio: 16/9; border-radius: var(--a2ui-radius-lg); overflow: hidden; background: var(--a2ui-bg-secondary);
  box-shadow: 0 0 0 1px var(--pxs-border-subtle); }
.pxv-ptile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; filter: saturate(0.6) brightness(0.55) blur(1px); transform: scale(1.02); }
.pxv-ptile[data-state="queued"] img { filter: saturate(0.3) brightness(0.35) blur(2px); }
.pxv-ptile::after { content: ''; position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(105deg, transparent 30%, color-mix(in srgb, var(--pxs-brand-secondary) 22%, transparent) 50%, transparent 70%);
  background-size: 250% 100%; animation: pxv-sweep 2.2s ease-in-out infinite; }
.pxv-ptile[data-state="queued"]::after, .pxv-ptile[data-state="failed"]::after { animation: none; background: none; }
@keyframes pxv-sweep { from { background-position: 120% 0; } to { background-position: -120% 0; } }
@media (prefers-reduced-motion: reduce) { .pxv-ptile::after { animation: none; } }
.pxv-pbody { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end; gap: 6px; padding: var(--a2ui-space-3); color: #fff; z-index: 1; }
.pxv-ptop { position: absolute; top: var(--a2ui-space-3); left: var(--a2ui-space-3); right: var(--a2ui-space-3); display: flex; justify-content: space-between; font-size: 11px; z-index: 1; }
.pxv-pchip { padding: 2px 8px; border-radius: 999px; background: rgba(0,0,0,0.55); backdrop-filter: blur(6px); color: #fff; font-variant-numeric: tabular-nums; }
.pxv-pstage { font-size: var(--a2ui-text-sm); font-weight: 600; text-shadow: 0 1px 3px rgba(0,0,0,0.6); }
.pxv-pnote { font-size: 11px; opacity: 0.8; text-shadow: 0 1px 3px rgba(0,0,0,0.6); }
.pxv-pbar { height: 3px; border-radius: 999px; background: rgba(255,255,255,0.18); overflow: hidden; }
.pxv-pbar > span { display: block; height: 100%; background: linear-gradient(90deg, var(--pxs-brand-primary), var(--pxs-brand-secondary)); transition: width 1s linear; }
.pxv-ptile[data-state="failed"] .pxv-pstage { color: var(--a2ui-warning, #f0b429); }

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
.pxv-ref { width: 150px; display: flex; flex-direction: column; gap: 6px; }
.pxv-ref-img { position: relative; aspect-ratio: 1; border-radius: var(--a2ui-radius-md); overflow: hidden; border: 1px solid var(--pxs-border-subtle); background: var(--a2ui-bg-tertiary); }
.pxv-ref-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
.pxv-ref-x { position: absolute; top: 4px; right: 4px; width: 20px; height: 20px; border: none; border-radius: 999px; background: rgba(0,0,0,0.65); color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.pxv-ref select { width: 100%; padding: 4px 6px; border-radius: 6px; font: inherit; font-size: 11px; background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle); }
.pxv-ref-note { width: 100%; min-height: 54px; resize: vertical; padding: 6px 8px; border-radius: 6px; font: inherit; font-size: 11px; line-height: 1.4; background: var(--a2ui-bg-tertiary); color: var(--a2ui-text-primary); border: 1px solid var(--pxs-border-subtle); }
.pxv-ref-note:focus { outline: none; border-color: var(--a2ui-accent); }
.pxv-ref-add { width: 150px; aspect-ratio: 1; border-radius: var(--a2ui-radius-md); border: 1px dashed var(--a2ui-border-default); background: none; color: var(--a2ui-text-tertiary);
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
  /** What each reference IS, in the user's words, by frame id. */
  const [refNotes, setRefNotes] = useState<Record<string, string>>({});
  /** "Character: the driver, short dark hair, no glasses" — the role as a prefix when there is one. */
  const describeRef = (id: string) => [REF_ROLES.find((r) => r.id === refRoles[id])?.label.toLowerCase(), refNotes[id]?.trim()].filter(Boolean).join(': ');
  const [framing, setFraming] = useState('');
  const [framingText, setFramingText] = useState('');

  /**
   * THE DECONSTRUCTION LANDS HERE. The agent returns the model's formula filled in plus the specs it
   * chose — those become the panel's contents. It fills, it does not overwrite: once you have edited
   * the prompt yourself, a later plan does not wipe your words.
   */
  useEffect(() => {
    if (!plan || touched) return;
    // A multi-shot plan: the Prompt box is SHARED CONTEXT — who, where, the camera's base — and
    // never what happens. What happens lives in the gaps. Appending the whole brief to every clip
    // told the cruise clip to downshift and pull away, and it did.
    const multi = (plan.beats?.length ?? 0) >= 2;
    const isAction = (p: { id: string; label: string }) => /scene|motion|action|event|beat|audio|sound|timing|what happens/i.test(`${p.id} ${p.label}`);
    const assembled = (plan.parts ?? [])
      .filter((p) => !multi || !isAction(p))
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
    // THE AGENT'S PLAN FILLS THE EDITOR. Each shot is a gap — its words, its length — between two
    // anchors. Anchors the agent named (from pinned stills) are filled; the rest are empty slots
    // for you to drop an image into, or leave empty and let the chain bridge them. A plan is never
    // a wall of text on the canvas; it is the editor, filled in.
    const planned = plan?.beats ?? [];
    if (anchors.length === 0 && planned.length >= 2) {
      const slots: string[] = [];
      for (const [i, b] of planned.entries()) {
        if (i === 0) slots.push(b.startFrame ?? '');
        slots.push(b.endFrame ?? planned[i + 1]?.startFrame ?? '');
      }
      // A shot's words go on the slot it OPENS on; the ending slot gets nothing to say unless the plan does.
      setAnchors(slots.map((u, i) => ({ id: `agent-anchor-${i}`, url: u, note: planned[i]?.prompt ?? '' })));
      setGaps(planned.map((b) => ({ durationSec: Math.max(2, Math.round(b.durationSec ?? 5)) })));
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
  /**
   * Providers reject small reference images (fal: under 300×300). A refused render is the worst
   * place to learn that, so a reference is measured when it is added: under the floor it is
   * upscaled to 512 on its short side, the card says so, and the user can replace it with a bigger
   * one. Upscaling is honest about what it is — a sharper original is always better.
   */
  const REF_MIN = 300;
  const [refSmall, setRefSmall] = useState<Record<string, string>>({});
  const addReferences = (files: FileList | null) => {
    if (!files || !refOffer) return;
    const room = refOffer.capacity - references.length;
    Array.from(files).slice(0, Math.max(0, room)).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const src = typeof reader.result === 'string' ? reader.result : '';
        if (!src) return;
        const id = `ref-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const img = new Image();
        img.onload = () => {
          let url = src;
          if (img.naturalWidth < REF_MIN || img.naturalHeight < REF_MIN) {
            const scale = 512 / Math.min(img.naturalWidth, img.naturalHeight);
            const c = document.createElement('canvas');
            c.width = Math.round(img.naturalWidth * scale);
            c.height = Math.round(img.naturalHeight * scale);
            const ctx = c.getContext('2d');
            if (ctx) { ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, c.width, c.height); url = c.toDataURL('image/png'); }
            setRefSmall((m) => ({ ...m, [id]: `${img.naturalWidth}×${img.naturalHeight} — upscaled to ${c.width}×${c.height}. A sharper original would hold identity better.` }));
          }
          setFrames((prev) => [...prev, { id, slot: 'reference', url }]);
        };
        img.onerror = () => setFrames((prev) => [...prev, { id, slot: 'reference', url: src }]);
        img.src = src;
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
    const prompt = [scene.trim(), framingWords ? `Camera: ${framingWords}.` : ''].filter(Boolean).join(' ');
    // Each reference's words ride on the request, index-aligned — the adapter addresses it in the
    // model's own syntax. Never written as @ImageN here: that is Seedance's syntax, and on Kling it
    // was a reference index pointing at nothing.
    const referenceNotes = references.map((r) => describeRef(r.id ?? ''));
    const req = { ...framesToRequest(frames), ...(referenceNotes.some(Boolean) ? { referenceNotes } : {}) };
    return { prompt, shot: req, framingWords, referenceNotes };
  };

  /**
   * WHAT IS RENDERING, shown the instant Render is pressed: one tile per clip, its opening image as
   * the thumbnail, its own state and time. A render that takes minutes must look like it is moving
   * from the first second — a button that says "Rendering" is not a render process.
   */
  type Pending = { id: string; thumb?: string; label: string; state: 'queued' | 'rendering' | 'failed'; startedAt?: number; note?: string };
  const [pending, setPending] = useState<Pending[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (pending.length === 0) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [pending.length]);
  /** A typical render for this provider — an estimate, labelled as one. Measured: Grok ~40s, fal ~3 min. */
  const typicalSec = model?.provider === 'xai' ? 45 : 170;
  const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.floor(sec % 60))).padStart(2, '0')}`;

  /**
   * THE EDITOR RENDERS AS A CHAIN. Each gap is one shot: it opens on its anchor and lands on the
   * next, with its own words and length. The job outlives this request; the clips land in the grid
   * as they finish and the sequence goes to Film.
   */
  async function renderAnchored() {
    if (!model || anchors.length < 2) return;
    const { framingWords, referenceNotes } = composeRequest();
    const tail = [scene.trim(), framingWords ? `Camera: ${framingWords}.` : ''].filter(Boolean).join(' ');
    const usedGaps = gaps.slice(0, anchors.length - 1);
    const totalSec = usedGaps.reduce((t, g) => t + g.durationSec, 0);
    // ONE GENERATION when the model can hold the whole scene: the first image opens it, the middle
    // images are keyframes at their cumulative seconds, the last image lands it, and each gap's
    // words become the script at the second that gap starts. No seams — a chain of separate clips
    // re-guesses velocity at every cut (the car going backwards) and an end frame holds its state
    // across the seam (the flame that never goes out). One clip has neither problem.
    type Beat = { prompt: string; durationSec: number; startFrame?: string; endFrame?: string; keyframes?: { url: string; atSec: number }[]; timeline?: { atSec: number; note: string }[] };
    const nativeMax = framePlan?.midShotKeyframes.native ? (framePlan.midShotKeyframes.max ?? 0) : -1;
    // A CUT splits the row into segments — image A, then image B, no motion between. Each segment
    // is its own generation (one continuous clip where the model can hold it); the job joins them.
    const segments: { from: number; to: number }[] = [];
    let segStart = 0;
    usedGaps.forEach((g, i) => {
      if (g.cut && anchors[i + 1]?.url) { segments.push({ from: segStart, to: i + 1 }); segStart = i + 1; }
    });
    segments.push({ from: segStart, to: anchors.length - 1 });
    const beats: Beat[] = [];
    let oneClip = true;
    for (const seg of segments) {
      const segGaps = usedGaps.slice(seg.from, seg.to);
      const segSec = segGaps.reduce((t, g) => t + g.durationSec, 0);
      const mids = anchors.slice(seg.from + 1, seg.to).filter((a) => a.url).length;
      if (nativeMax >= mids && segSec <= maxDuration) {
        let at = 0;
        const keyframes: { url: string; atSec: number }[] = [];
        const timeline: { atSec: number; note: string }[] = [];
        segGaps.forEach((g, k) => {
          const i = seg.from + k;
          // The slot's words, then the camera's move toward the next slot — one line at this second.
          const here = [anchors[i]?.note?.trim(), g.camera?.trim() ? `camera: ${g.camera.trim()}` : ''].filter(Boolean).join('; ');
          if (here) timeline.push({ atSec: at, note: here });
          at += g.durationSec;
          // The image after this gap is a keyframe at the second the gap ends — unless it is the last.
          if (k < segGaps.length - 1 && anchors[i + 1]?.url) keyframes.push({ url: anchors[i + 1]!.url, atSec: at });
        });
        const endNote = anchors[seg.to]?.note?.trim();
        if (endNote) timeline.push({ atSec: Math.max(0, segSec - 0.5), note: `ends on: ${endNote}` });
        const last = anchors[seg.to]?.url;
        beats.push({
          prompt: tail || 'The scene unfolds as scripted.',
          durationSec: segSec,
          ...(anchors[seg.from]?.url ? { startFrame: anchors[seg.from]!.url } : {}),
          ...(endOffer && endOffer.capacity > 0 && last ? { endFrame: last } : {}),
          ...(keyframes.length ? { keyframes } : {}),
          ...(timeline.length ? { timeline } : {}),
        });
      } else {
        oneClip = false;
        segGaps.forEach((g, k) => {
          const i = seg.from + k;
          beats.push({
            prompt:
              [
                anchors[i]?.note?.trim() ? `Opens on: ${anchors[i]!.note!.trim()}.` : '',
                g.camera?.trim() ? `Camera: ${g.camera.trim()}.` : '',
                anchors[i + 1]?.note?.trim() ? `Ends on: ${anchors[i + 1]!.note!.trim()}.` : '',
                tail,
              ].filter(Boolean).join(' ') || `From slot ${i + 1} to slot ${i + 2}.`,
            durationSec: g.durationSec,
            // An empty slot means "bridge from the last clip's final frame" — the chain does that itself.
            ...(anchors[i]!.url ? { startFrame: anchors[i]!.url } : {}),
            ...(endOffer && endOffer.capacity > 0 && anchors[i + 1]!.url ? { endFrame: anchors[i + 1]!.url } : {}),
          });
        });
      }
    }
    oneClip = oneClip && beats.length === 1;
    setRendering(true);
    setStage('Starting…');
    const runId = `run-${Date.now()}`;
    const startedAt = Date.now();
    setPending(beats.map((b, i) => ({
      id: `${runId}-${i}`,
      thumb: anchors[i]?.url || anchors.find((a) => a.url)?.url,
      label: oneClip ? `One ${b.durationSec}s clip · ${anchors.filter((a) => a.url).length} images` : `Clip ${i + 1} of ${beats.length} · ${b.durationSec}s`,
      state: i === 0 ? 'rendering' : 'queued',
      startedAt: i === 0 ? startedAt : undefined,
    })));
    setView('clips');
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          beats,
          modelId: model.id,
          audio: audio && !!model.video?.nativeAudio,
          references: references.map((r) => r.url),
          ...(referenceNotes.some(Boolean) ? { referenceNotes } : {}),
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
      // Watch the job: refresh the grid as each clip lands; stop when it settles.
      if (jobId) {
        const poll = async () => {
          try {
            const r = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' });
            const j = (await r.json()) as { status?: string; progress?: { stage?: string }; clips?: unknown[]; error?: string };
            setStage(j.progress?.stage ?? '');
            const produced = j.clips?.length ?? 0;
            setClips((c) => (produced !== c.length ? Array.from({ length: produced }, () => ({ url: '', modelLabel: '' })) : c));
            // Finished clips leave the rendering row (they are in the grid now); the next one starts.
            setPending((prev) => prev
              .filter((p) => Number(p.id.split('-').pop()) >= produced)
              .map((p) => Number(p.id.split('-').pop()) === produced && p.state === 'queued' ? { ...p, state: 'rendering', startedAt: Date.now() } : p));
            if (j.status === 'running' || j.status === 'queued') setTimeout(poll, 3000);
            else {
              setRendering(false); setStage('');
              setPending((prev) => (j.status === 'done' ? [] : prev.map((p) => ({ ...p, state: 'failed', note: j.error || `Stopped — ${produced} of ${beats.length} rendered and saved` }))));
            }
          } catch { setTimeout(poll, 5000); }
        };
        void poll();
      } else { setRendering(false); setStage(''); }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'The render could not start.';
      setPending((prev) => prev.map((p) => ({ ...p, state: 'failed', note: msg })));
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
    const pid = `single-${t0}`;
    setPending([{ id: pid, thumb: shot.startFrame ?? references[0]?.url, label: `${duration}s · ${model.label.split('(')[0].trim()}`, state: 'rendering', startedAt: t0 }]);
    setView('clips');
    let failed = '';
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
          else if (evt.type === 'gen_error' && evt.message) failed = evt.message;
          // A render from a blank workspace is the project's first act: adopt the thread the route
          // created so the grid, the chat and the next render all land in the same place.
          else if (evt.type === 'done' && evt.thread_id && !threadId) {
            useChatTurnsStore.setState({ threadId: evt.thread_id });
            try { window.localStorage.setItem(THREAD_STORAGE_KEY, evt.thread_id); } catch { /* private mode */ }
          }
        }
      }
    } catch (err) {
      failed = err instanceof Error ? err.message : 'The render could not start.';
    } finally {
      clearInterval(ticker);
      setRendering(false);
      setStage('');
      // Landed → the tile leaves (the clip is in the grid). Failed → it stays, saying why.
      setPending((prev) => (failed ? prev.map((p) => (p.id === pid ? { ...p, state: 'failed', note: failed } : p)) : prev.filter((p) => p.id !== pid)));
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

  /**
   * CONTINUE FROM HERE. The clip landed somewhere good — better than the plate that was planned —
   * so the next clip opens on its last frame. The frame is extracted server-side and becomes the
   * editor's first image, with an empty next slot: say what happens, add where it lands, render.
   */
  const continueFrom = useCallback(async (img: StageImage) => {
    if (!img.assetId) return;
    toastManager.info('Taking the last frame…');
    try {
      const res = await fetch(`/api/assets/${img.assetId}/last-frame`, { method: 'POST' });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error || `HTTP ${res.status}`);
      setAnchors([{ id: `cont-${Date.now()}`, url: data.url }, { id: `cont-next-${Date.now()}`, url: '' }]);
      setGaps([{ durationSec: Math.min(5, maxDuration) }]);
      chooseView('editor');
      toastManager.success('The next clip opens where that one ended');
    } catch (err) {
      toastManager.error(err instanceof Error ? err.message : 'Could not take the last frame.');
    }
  }, [maxDuration]);

  /** What Render will do on THIS model: one continuous clip, or N clips stitched into one. */
  const editorSec = gaps.slice(0, Math.max(0, anchors.length - 1)).reduce((t, g) => t + g.durationSec, 0);
  const editorCuts = gaps.slice(0, Math.max(0, anchors.length - 1)).filter((g, i) => g.cut && anchors[i + 1]?.url).length;
  const editorOneClip = editorCuts === 0 && !!framePlan?.midShotKeyframes.native && (framePlan.midShotKeyframes.max ?? 0) >= Math.max(0, anchors.length - 2) && editorSec <= maxDuration;
  const renderLabel = anchors.length < 2 ? 'Render' : editorOneClip ? `Render one ${editorSec}s clip` : editorCuts > 0 ? `Render ${editorCuts + 1} pieces → one video` : `Render ${anchors.length - 1} clips → one video`;

  // Long for ONE piece — the honest signal toward Film. A note, never a redirect.
  const runsLong = anchors.length >= 2 && gaps.slice(0, anchors.length - 1).reduce((t, g) => t + g.durationSec, 0) > 30;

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

        {view === 'editor' ? (
          <div className="pxv-board-scroll">
            <AnchorEditor
              anchors={anchors}
              gaps={gaps}
              onChange={(a, g) => { setAnchors(a); setGaps(g); }}
              onClear={() => { setAnchors([]); setGaps([]); }}
              maxDurationSec={maxDuration}
              endFrameSupported={!!endOffer && endOffer.capacity > 0}
              endFrameWhy={endOffer?.unavailable}
            />
          </div>
        ) : (
          <div className="pxv-grid">
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
              {pending.length > 0 ? (
                <div className="pxv-pending" aria-live="polite">
                  {pending.map((p) => {
                    const sec = p.startedAt ? (now - p.startedAt) / 1000 : 0;
                    const queued = p.state === 'rendering' && /queued/i.test(stage);
                    const pct = p.state === 'rendering' && !queued ? Math.min(92, (sec / typicalSec) * 100) : 0;
                    return (
                      <div className="pxv-ptile" data-state={p.state} key={p.id}>
                        {p.thumb ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.thumb} alt="" />
                        ) : null}
                        <div className="pxv-ptop">
                          <span className="pxv-pchip">{p.label}</span>
                          {p.state === 'rendering' ? <span className="pxv-pchip">{mmss(sec)}</span> : p.state === 'failed' ? (
                            <button type="button" className="pxv-pchip" style={{ border: 'none', cursor: 'pointer' }} onClick={() => setPending((prev) => prev.filter((x) => x.id !== p.id))}>Dismiss</button>
                          ) : null}
                        </div>
                        <div className="pxv-pbody">
                          <span className="pxv-pstage">
                            {p.state === 'queued' ? 'Waiting for the clip before it' : p.state === 'failed' ? 'Did not render' : sec < typicalSec ? (stage && !/^Starting/.test(stage) ? stage : 'Rendering…') : 'Taking longer than usual…'}
                          </span>
                          <span className="pxv-pnote">
                            {p.state === 'failed' ? p.note : queued ? 'waiting in the provider\'s queue — the render clock starts when it dequeues' : p.state === 'rendering' ? `usually ≈ ${mmss(typicalSec)} on ${model?.label.split('(')[0].trim()}` : 'opens on this image'}
                          </span>
                          {p.state === 'rendering' && !queued ? <div className="pxv-pbar"><span style={{ width: `${pct}%` }} /></div> : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              <ImageStage
                images={projectClips}
                generating={false}
                onSaveAsset={saveClip}
                onContinue={continueFrom}
                medium="video"
              />
            </div>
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
            <div className="pxv-card-label">{anchors.length >= 2 ? 'Shared context' : 'Prompt'} <span className="pxv-card-hint">{anchors.length >= 2 ? 'goes with every clip — who, where, the camera. Not what happens.' : plan && !touched ? 'written by the agent' : 'the shot in words'}</span></div>
            <textarea
              className="pxv-textarea"
              value={scene}
              onChange={(e) => { setScene(e.target.value); setTouched(true); }}
              placeholder={anchors.length >= 2 ? 'Orange Lamborghini Gallardo Spyder, one driver, elevated freeway at dusk, drone tracking alongside. (What happens goes in each clip.)' : 'Describe the shot to the agent and it writes this — or write it yourself.'}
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
                    <option value="">What is it?</option>
                    {REF_ROLES.map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
                  </select>
                  {refSmall[r.id ?? ''] ? <div className="pxv-why" style={{ color: 'var(--a2ui-warning, #d29922)' }}>{refSmall[r.id ?? '']}</div> : null}
                  <textarea
                    className="pxv-ref-note"
                    value={refNotes[r.id ?? ''] ?? ''}
                    placeholder="Who or what this is — the driver, short dark hair, no glasses"
                    onChange={(e) => setRefNotes((m) => ({ ...m, [r.id ?? '']: e.target.value }))}
                    aria-label={`Describe reference ${i + 1}`}
                  />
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
            <Icon name="sparkles" size={16} /> {rendering ? `${stage || 'Rendering'}` : renderLabel}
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
