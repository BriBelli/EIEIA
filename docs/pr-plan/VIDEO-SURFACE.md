# Video surface — shots in the center, clips in a grid, a real Sequence section

**Status:** approved in principle (Brian, 2026-10-10). Supersedes the "storyboard strip" scaffold in
`VideoWorkspace`.

## Why

After seven paid renders of one car shot the engine is right and the surface is wrong:

- The agent now plans a vehicle shot correctly on its own (short shots, locked camera, bounded speed,
  a backfire that ends) — **and the plan + its progress are buried in the middle panel** while the
  center shows a cramped horizontal strip of clips. Brian waited a minute with no idea what was happening.
- Finished clips are shown as a strip; the Image section shows results as a **grid** and that is the
  shape that works. A clip is a result, not a timeline entry.
- "Sequence" is a row under the strip. It needs to be a **section**: clips in play order, a transition
  between each pair with its own instruction, add / drag / insert, assemble. Simple, AI-centric, not a
  multi-track NLE (that is a later *advanced* view, if ever).
- Plates can't be handed to the agent with a time. Competitors do `@ref at 0:04`; our engine already
  takes opening / mid-frame / closing with `atSec` — only the composer and the agent's mapping are missing.
- Vocabulary: "beats" and "moments" are out. **Shot** (planned render), **Clip** (rendered file),
  **Sequence** (clips in order), **Transition** (between two), **Mid-frame** (a still at a second).

## Goal

Video section center = **the work**: the agent's shot plan with live per-shot progress while a
render runs; a grid of clips otherwise. Sequence = **its own section** with Brian's card design.
The agent box accepts `@plate at 0:04`.

## Steps

### 1. Center = shot plan + progress; clips as a grid *(this PR)*
- `ChainPanel` (renamed in copy: shots, not beats) moves from the builder column to the **center**
  when the agent has proposed shots or a chain job is live. Each shot: its prompt, its length, its
  state (queued / rendering · elapsed / done with the clip inline / failed with the reason).
- When nothing is running, the center is a **clip grid** reusing `ImageStage` (it already plays
  `.mp4`), grouped by render, newest first, with the same hover actions (save, open, download).
- The builder column keeps: Model (+ Also render on), Scene, Duration, Sound, Shot cards, Camera.
- Every user-facing "beat" → "shot". Engine event names stay (`beat_start` etc.) — internal.

### 2. Film section *(next PR)*
- New primary-nav item **Film** (Chat · Image · Video · Film) — Brian's name for it. The sequence lives there; it is never a panel inside Video (no room).
- Brian's design: `[clip] → (transition box) → [clip] → … → [+]`. Each clip card: thumbnail, length,
  source shot's prompt (read-only), remove. Each transition box: an instruction ("hard cut", "the
  flame carries over", "dissolve 0.5s") — sent to the assembler; empty = straight cut.
- Add from the project's clips (picker) or **"Render a shot here"** (opens the builder with the
  previous clip's last frame as the opening frame — the existing chain bridge, exposed).
- Drag to reorder, insert between, remove. Nothing re-renders on reorder (already true).
- **Assemble** = the existing fal ffmpeg merge; transitions with an instruction get a crossfade
  first (ffmpeg xfade), anything richer is a later step.
- Multi-track timeline: **out**. If it comes, it is an "Advanced" view of the same sequence data.

### 3. `@plate at 0:04` in the agent box *(after 2)*
- Composer already resolves `@name` → asset. Add the optional time: `@name at 0:04` / `at 4s` /
  `opening` / `closing`. Parsed client-side into `{assetId, url, slot, atSec}` alongside the text.
- The video agent receives the list and maps it onto `startFrame` / `keyframes` / `endFrame` of the
  shot it plans (and, for a chain, onto the shot whose time range contains it). It must say in its
  reply which model honors the time exactly (FLUX.3) and which treats it as a request (the rest).
- Chat input hint: "@ to reference a plate · add *at 0:04* to pin it to a second".

### 4. Video = one clip; the canvas is the shot; the panel is a form *(done 2026-10-11)*
- Brian's three calls after using 1–3: a multi-shot plan is Film's work, not Video's — the agent says
  so and the store hands the user to Film, where the shots render and drop into the sequence.
- The card strip moves to the **canvas** (`Shot | Clips` views) with room to work; the camera's
  MOTION is written per segment between cards, because motion changes within a shot.
- The panel is a short form in decision order: Model (audio switch at its foot) → Duration →
  Prompt (agent-written, editable) → References (with a role) → Camera (framing only).
  One model at a time; "Also render on" removed.

### 5. Images anchor the video — the Video editor *(done 2026-10-11)*
- Brian, with the fight-scene method as reference: AI video is made from STILLS the piece must pass
  through; each gap between two stills is one clip (start frame → end frame, the words say what
  happens between); the clips chain into one continuous piece. The seams are the images.
- Video canvas defaults to **Clips**; the **Editor** view is a row of anchors with a prompt + length per
  gap. Render = one job, one shot per gap, each shot opening on its anchor and landing on the next —
  the chain no longer extracts a bridging frame when the next shot brings its own anchor.
- The agent is taught the method: with two or more pinned stills it plans one shot per gap, with
  `startFrame`/`endFrame` set to the stills' urls. The one-clip card strip (mid-frames + per-segment
  camera moves) is removed — it was a weaker version of this.

### 6. Segments don't make a film; length does *(done 2026-10-11)*
- Brian: a fight scene with five anchors is still ONE video. Film is for STITCHING distinct videos.
  Sending every multi-shot plan to Film would push everyone there for everything.
- No auto-redirect. The agent's shots render in Video; an anchored plan fills the Editor (stills +
  a gap per shot). The one signal toward Film is a soft note when a piece runs past ~30s.

## Out of scope

- Multi-track / layered timeline, audio tracks, titles, color — a later advanced view.
- New models or registry work. Transition *rendering* beyond cut / crossfade.
- The Image section — unchanged.

## Verify

- Ask for the Lamborghini shot in the agent box with no craft words → the center shows 3 shots with
  the physics language, each one's progress and clip as it lands; no waiting in the dark.
- Clips from the last two days appear as a grid in Video when idle; hover → save / download work.
- "beat" does not appear anywhere a user reads.
- (Step 2) Film section: add two clips, type a transition, drag to reorder, Assemble → one file.
- (Step 3) `@plate1 at 0:04` lands as a mid-frame at 4s on FLUX.3 and as a timed reference on Kling.
