/**
 * fal VIDEO adapter — the access layer for Seedance 2.0 (and next Kling and HappyHorse, which live on
 * the same platform and speak the same queue protocol).
 *
 * fal is a QUEUE, not a request/response API: you POST to `queue.fal.run/{endpoint}`, get a
 * `request_id` back immediately, poll a status URL while it runs, then fetch the result. That is why
 * the video seam streams job events — a 75-second render with no signal between "sent" and "done" is
 * indistinguishable from a hang, which is the same "where did it go?" hole the image fan status panel
 * exists to close.
 *
 * ENDPOINT PER TASK: Seedance exposes text-to-video, image-to-video and reference-to-video as
 * SEPARATE endpoints with different required inputs — the same "capability is a route, not a flag"
 * shape as Recraft's vector models. Sending references to the text endpoint does not fail loudly; it
 * silently ignores them, so the endpoint is chosen from what the caller actually supplied.
 *
 * Schemas and prices verified live 2026-08-29 against fal's OpenAPI; both paths confirmed rendering.
 */

import {
  registerVideoExecutor,
  type VideoClip,
  type VideoErrorReason,
  type VideoEvent,
  type VideoExecutor,
  type VideoRequest,
} from '../video-executor';

/** Registry model id → the fal endpoint FAMILY (the task suffix is appended per request). */
const ENDPOINT_FAMILY: Record<string, string> = {
  'flux-3-video': 'blackforestlabs/flux-3',
  'seedance-2': 'bytedance/seedance-2.0',
  'seedance-2.5': 'bytedance/seedance-2.5',
  'kling-3': 'fal-ai/kling-video/v3/pro',
  'happy-horse-1.1': 'alibaba/happy-horse/v1.1',
};

/** Which input dialect a family speaks. Same platform and queue, genuinely different parameters —
 *  Kling takes `multi_prompt`/`shot_type` for sequences and a negative prompt; Seedance takes
 *  resolution tiers and up to 9 index-addressable references. One planner per dialect. */
const DIALECT: Record<string, Dialect> = {
  'flux-3-video': 'flux3',
  'seedance-2': 'seedance',
  'seedance-2.5': 'seedance',
  'kling-3': 'kling',
  'happy-horse-1.1': 'happyhorse',
};
type Dialect = 'seedance' | 'kling' | 'happyhorse' | 'flux3';

/** Happy Horse takes duration as an INTEGER (Seedance and Kling both take a string) and offers the
 *  widest aspect range in the roster. A wrong TYPE is a 422, so the dialects cannot be merged. */
const HH_ASPECTS = new Set(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', '9:21', '5:4', '4:5']);
const HH_RESOLUTIONS = new Set(['720p', '1080p']);
const HH_MAX_REFERENCES = 4;

const KLING_ASPECTS = new Set(['16:9', '9:16', '1:1']);
/** Kling accepts whole seconds 3–15. */
const KLING_DURATIONS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/**
 * Duration enums are per MODEL, not per dialect: Seedance 2.0 accepts 4-15s, 2.5 accepts 4-30s.
 * Sharing one range would silently clamp a 30-second request on 2.5 to 15 — the model's headline
 * capability, paid for and unreachable, with nothing reporting why.
 */
const DURATIONS_BY_FAMILY: Record<string, number[]> = {
  'bytedance/seedance-2.5': Array.from({ length: 27 }, (_, i) => i + 4), // 4..30
};
const DEFAULT_DURATIONS = Array.from({ length: 12 }, (_, i) => i + 4); // 4..15
const ASPECTS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']);
const RESOLUTIONS = new Set(['480p', '720p', '1080p', '4k']);
/** Per-second price by resolution (fal, verified 2026-08-29) — video cost scales with BOTH. */
const COST_PER_SEC: Record<string, number> = { '480p': 0.07, '720p': 0.16, '1080p': 0.34, '4k': 1.37 };
/** Seedance reference caps, from the live schema: 9 images + 3 clips + 3 audio in ONE generation. */
const MAX_REFERENCES = 9;
const MAX_VIDEO_REFS = 3;
const MAX_AUDIO_REFS = 3;

/** How long we wait for one clip before calling it: video is minutes, but not unbounded. */
/** Generating time before we give up — queue time does not count against it. */
const MAX_WAIT_MS = 15 * 60_000;
/** Wall-clock ceiling including the queue, so a provider that never dequeues still ends. */
const MAX_TOTAL_MS = 45 * 60_000;
const POLL_MS = 3_000;

/** Snap a requested duration onto the enum THIS model actually accepts. */
function clampDuration(sec: number | undefined, family: string): string {
  if (!sec) return 'auto';
  const range = DURATIONS_BY_FAMILY[family] ?? DEFAULT_DURATIONS;
  return String(range.reduce((a, b) => (Math.abs(b - sec) < Math.abs(a - sec) ? b : a)));
}

function statusFrom(code: number): VideoErrorReason {
  if (code === 401 || code === 403) return 'no_key';
  if (code === 402) return 'rate_limited';
  if (code === 429) return 'rate_limited';
  if (code === 422 || code === 400) return 'bad_request';
  return 'unknown';
}

/**
 * Pick the endpoint and build its input from what the caller actually supplied — the inputs ARE the
 * task. Pure and exported so this routing can be proven WITHOUT a paid render.
 */
export function planFalRequest(
  rawReq: VideoRequest,
  family: string,
  dialect: Dialect = 'seedance',
): { path: string; input: Record<string, unknown> } {
  // The per-card script is folded into the prompt ONCE, here, for every dialect — so a planner
  // added later cannot forget it, and a card's instruction can never be silently dropped.
  const req = withScript(rawReq);
  if (dialect === 'kling') return planKling(req, family);
  if (dialect === 'happyhorse') return planHappyHorse(req, family);
  if (dialect === 'flux3') return planFlux3(req, family);
  return planSeedance(req, family);
}

/** Happy Horse: integer durations, the widest aspect range, and a reference pool. */
function planHappyHorse(req: VideoRequest, family: string): { path: string; input: Record<string, unknown> } {
  const input: Record<string, unknown> = { prompt: req.prompt };
  if (req.aspectRatio && HH_ASPECTS.has(req.aspectRatio)) input.aspect_ratio = req.aspectRatio;
  if (req.resolution && HH_RESOLUTIONS.has(req.resolution)) input.resolution = req.resolution;
  // INTEGER, not a string — the same value in the wrong type is a 422.
  if (req.durationSec) input.duration = Math.max(3, Math.min(15, Math.round(req.durationSec)));

  if (req.startFrame) {
    input.image_url = req.startFrame;
    return { path: `${family}/image-to-video`, input };
  }
  if (req.references && req.references.length > 0) {
    input.image_urls = req.references.slice(0, HH_MAX_REFERENCES);
    const notes = (req.referenceNotes ?? []).slice(0, HH_MAX_REFERENCES).map((n, i) => (n ? `image ${i + 1}: ${n}` : '')).filter(Boolean);
    if (notes.length) input.prompt = `${req.prompt}\n\nReferences — ${notes.join('; ')}. Keep each exactly as shown.`;
    return { path: `${family}/reference-to-video`, input };
  }
  return { path: `${family}/text-to-video`, input };
}

/**
 * Kling: the SEQUENCE model. `multi_prompt` renders several shots as one clip with a shared audio
 * timeline — the reason it exists in the roster — so a sequence request must reach that parameter
 * rather than being flattened into a single prompt.
 */
function planKling(req: VideoRequest, family: string): { path: string; input: Record<string, unknown> } {
  const input: Record<string, unknown> = {};
  const shots = (req.shots ?? []).filter((s) => s.trim());
  if (shots.length > 1) {
    // Each shot is an OBJECT with its own duration — not a bare string (fal rejects those with a
    // 422 the queue reports as COMPLETED, which is how this hid). Split the requested runtime evenly
    // across shots so a 10s three-shot sequence is three ~3s beats rather than three 10s clips.
    const per = req.durationSec ? Math.max(1, Math.min(15, Math.round(req.durationSec / shots.length))) : 5;
    input.multi_prompt = shots.map((prompt) => ({ prompt, duration: String(per) }));
    input.shot_type = 'customize'; // the caller wrote the shots; don't let the model re-cut them
  } else {
    input.prompt = shots[0] ?? req.prompt;
  }
  if (req.negativePrompt) input.negative_prompt = req.negativePrompt;
  if (req.aspectRatio && KLING_ASPECTS.has(req.aspectRatio)) input.aspect_ratio = req.aspectRatio;
  if (typeof req.audio === 'boolean') input.generate_audio = req.audio;
  if (req.durationSec && !input.multi_prompt) {
    input.duration = String(
      KLING_DURATIONS.reduce((a, b) => (Math.abs(b - req.durationSec!) < Math.abs(a - req.durationSec!) ? b : a)),
    );
  }
  // ELEMENTS — Kling 3's identity lock. A reference image becomes an element (frontal view + the
  // other angles), addressed in the prompt as @Element1. Without it Kling keeps the face for the
  // first second it can see it and then re-imagines the person: hair grows, glasses appear. The
  // first reference is the frontal view; up to three more are its other angles. (fal schema,
  // verified live 2026-10-13.)
  const refs = (req.references ?? []).filter(Boolean).slice(0, 4);
  if (refs.length > 0) {
    // One ELEMENT per reference — the driver, the car — each addressed by name with its own words.
    input.elements = refs.map((url) => ({ frontal_image_url: url, reference_image_urls: [url] }));
    const notes = req.referenceNotes ?? [];
    const legend = refs.map((_, i) => `@Element${i + 1}${notes[i] ? ` is ${notes[i]}` : ''}`).join('; ');
    if (typeof input.prompt === 'string') {
      input.prompt = `${input.prompt}\n\n${legend}. Keep each exactly as shown in every frame — identical face, hair, wardrobe, vehicle.`;
    }
  }
  // START → END. Kling 3 lands on an end frame (`end_image_url`). This used to be dropped here,
  // so every anchored "lands on" still was silently thrown away and the second half of each clip
  // was improvised — the identity drift, the wrong side of the road. The anchor IS the fix.
  if (req.startFrame) {
    input.start_image_url = req.startFrame;
    if (req.endFrame) input.end_image_url = req.endFrame;
    return { path: `${family}/image-to-video`, input };
  }
  return { path: `${family}/text-to-video`, input };
}

/**
 * FLUX.3 — the only family here that takes a frame at a CHOSEN MOMENT.
 *
 * `keyframes` is a list of { image_url, frame_index }. The seam speaks in SECONDS because a caller
 * should not have to know a model's frame rate; the conversion to an index happens here, where the
 * rate is a fact about this model rather than a number the UI had to guess.
 *
 * Verified live 2026-10-09: duration is an INTEGER 5-20, resolution '720p' or '1080p'.
 */
function planFlux3(req: VideoRequest, family: string): { path: string; input: Record<string, unknown> } {
  const FPS = 24;
  const input: Record<string, unknown> = { prompt: req.prompt };
  if (req.resolution === '720p' || req.resolution === '1080p') input.resolution = req.resolution;
  // 5-20, integers only — anything else is a hard rejection rather than a clamp.
  input.duration = Math.max(5, Math.min(20, Math.round(req.durationSec ?? 5)));

  // Opening and closing stills are just keyframes at the two ends, so one list expresses all of it.
  const timed = [...(req.keyframes ?? [])];
  if (req.startFrame) timed.unshift({ url: req.startFrame, atSec: 0 });
  if (req.endFrame) timed.push({ url: req.endFrame, atSec: req.durationSec ?? 5 });

  if (timed.length > 0) {
    const seen = new Set<number>();
    const keyframes = timed
      .sort((a, b) => a.atSec - b.atSec)
      .map((k) => ({ image_url: k.url, frame_index: Math.max(0, Math.round(k.atSec * FPS)) }))
      // Two stills on the SAME index is a contradiction the API cannot resolve — keep the first.
      .filter((k) => (seen.has(k.frame_index) ? false : (seen.add(k.frame_index), true)));
    input.keyframes = keyframes;
    return { path: `${family}/keyframes-to-video`, input };
  }
  return { path: `${family}/text-to-video`, input };
}

function planSeedance(req: VideoRequest, family: string): { path: string; input: Record<string, unknown> } {
  const input: Record<string, unknown> = { prompt: req.prompt };
  if (req.aspectRatio && ASPECTS.has(req.aspectRatio)) input.aspect_ratio = req.aspectRatio;
  if (req.resolution && RESOLUTIONS.has(req.resolution)) input.resolution = req.resolution;
  if (typeof req.audio === 'boolean') input.generate_audio = req.audio;
  input.duration = clampDuration(req.durationSec, family);

  // THE FALLBACK for a model with no keyframe parameter: attach the still as a REFERENCE and ask
  // for its timing in words. Seedance already addresses references positionally (@Image1), so the
  // timing rides on that same handle. It is a request the model may honour, never a guarantee —
  // which is exactly how `planFrames` describes it, so the UI can say so too.
  const timed = req.keyframes ?? [];
  if (timed.length > 0 && !req.startFrame) {
    const urls = timed.map((k) => k.url).slice(0, MAX_REFERENCES);
    input.image_urls = urls;
    const cues = timed
      .slice(0, MAX_REFERENCES)
      .map((k, i) => `@Image${i + 1} at ${fmtClock(k.atSec)}`)
      .join(', ');
    input.prompt = `${req.prompt}\n\nTiming: ${cues}. Reach each of these at the moment given, then carry on — do not hold on them.`;
    return { path: `${family}/reference-to-video`, input };
  }

  // A start frame — plus an end frame makes it keyframe interpolation.
  if (req.startFrame) {
    input.image_url = req.startFrame;
    if (req.endFrame) input.end_image_url = req.endFrame;
    return { path: `${family}/image-to-video`, input };
  }
  // References guide the whole clip rather than acting as frames — and they are not only images.
  // Seedance addresses each one from the PROMPT (@Image1, @Video2, @Audio1), so the adapter appends a
  // legend naming what each slot holds; without it the model receives the media but is never told
  // what to do with any of it.
  const images = (req.references ?? []).slice(0, MAX_REFERENCES);
  const videos = (req.videoRefs ?? []).slice(0, MAX_VIDEO_REFS);
  const audio = (req.audioRefs ?? []).slice(0, MAX_AUDIO_REFS);
  if (images.length > 0 || videos.length > 0 || audio.length > 0) {
    if (images.length) input.image_urls = images;
    if (videos.length) input.video_urls = videos;
    if (audio.length) input.audio_urls = audio;
    input.prompt = `${req.prompt}${seedanceLegend(images.length, videos.length, audio.length, req.referenceNotes ?? [])}`;
    return { path: `${family}/reference-to-video`, input };
  }
  return { path: `${family}/text-to-video`, input };
}

/**
 * Seedance addresses references positionally FROM THE PROMPT (@Image1, @Video2, @Audio1). Attaching
 * media without naming it is the silent-failure case: the request succeeds, the reference is ignored,
 * and nothing reports why. Returns '' when there is nothing attached.
 */
/**
 * Fold the per-card instructions into the prompt as a TIMECODED SCRIPT.
 *
 * No model here takes text per frame — FLUX.3's keyframes are image + index only — so "0:02: the
 * flame bursts on the upshift" has to travel in words. Every model reads a script; none promises to
 * keep time to it. That is the honest status: a pinned still on FLUX.3 is exact, a scripted line is
 * a request. The script goes AFTER the brief so the brief still leads, and reads as a shot list
 * rather than a second description competing with the first.
 */
export function withScript(req: VideoRequest): VideoRequest {
  const lines = (req.timeline ?? [])
    .filter((t) => (t.note ?? '').trim())
    .sort((a, b) => a.atSec - b.atSec)
    .map((t) => `${fmtClock(t.atSec)} — ${t.note.trim()}`);
  if (lines.length === 0) return req;
  return {
    ...req,
    prompt: `${req.prompt}\n\nTimeline, in order — reach each beat at the time given and keep moving:\n${lines.join('\n')}`,
  };
}

/** Seconds as a timestamp a model reads as time ("0:02"), not as a bare number it may treat as count. */
export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function seedanceLegend(images: number, videos: number, audio: number, notes: string[] = []): string {
  const parts: string[] = [];
  for (let i = 1; i <= images; i++) parts.push(notes[i - 1] ? `@Image${i} (${notes[i - 1]})` : `@Image${i}`);
  for (let i = 1; i <= videos; i++) parts.push(`@Video${i}`);
  for (let i = 1; i <= audio; i++) parts.push(`@Audio${i}`);
  if (parts.length === 0) return '';
  return `\n\nAttached references, addressable in this prompt: ${parts.join(', ')}.`;
}

/** Pull the provider's human sentence out of its error body, whatever shape it used. */
function providerMessage(body: string): string | undefined {
  if (!body) return undefined;
  try {
    const j = JSON.parse(body) as { detail?: unknown; message?: unknown; error?: unknown };
    const d = j.detail ?? j.message ?? j.error;
    if (typeof d === 'string') return d;
    // fal's validation errors are a list of { loc, msg } — the sentence is `msg`, the field is the
    // last `loc`. "Image dimensions are too small (frontal_image_url)" beats a JSON dump.
    if (Array.isArray(d)) {
      const lines = d
        .map((e) => {
          const o = (e ?? {}) as { msg?: unknown; loc?: unknown[] };
          const field = Array.isArray(o.loc) ? String(o.loc[o.loc.length - 1] ?? '') : '';
          return typeof o.msg === 'string' ? `${o.msg}${field && field !== 'body' ? ` (${field})` : ''}` : '';
        })
        .filter(Boolean);
      if (lines.length) return lines.join('; ').slice(0, 300);
    }
    if (d) return JSON.stringify(d).slice(0, 220);
  } catch {
    /* not JSON — fall through to the raw text */
  }
  return body.slice(0, 220);
}

/** Exposed for tests only. */
export const providerMessageForTest = providerMessage;

type Submitted = { request_id?: string; status_url?: string; response_url?: string };
type JobStatus = { status?: string; queue_position?: number };
type JobResult = { video?: { url?: string }; videos?: Array<{ url?: string }> };

class FalVideoExecutor implements VideoExecutor {
  readonly provider = 'fal';

  isConfigured(): boolean {
    return !!process.env.FAL_API_KEY;
  }

  /** Pull the provider's own explanation for a failed job. Never throws — a missing explanation is
   *  still better handled than a crash on the error path. */
  private async failureDetail(responseUrl: string | undefined, key: string): Promise<string> {
    if (!responseUrl) return '';
    try {
      const res = await fetch(responseUrl, { headers: { Authorization: `Key ${key}` } });
      const body = await res.text().catch(() => '');
      try {
        const parsed = JSON.parse(body) as { detail?: unknown; error?: unknown; message?: unknown };
        const d = parsed.detail ?? parsed.error ?? parsed.message;
        return (typeof d === 'string' ? d : JSON.stringify(d ?? '')).slice(0, 300);
      } catch {
        return body.slice(0, 300);
      }
    } catch {
      return '';
    }
  }

  async *generate(req: VideoRequest): AsyncIterable<VideoEvent> {
    const key = process.env.FAL_API_KEY;
    if (!key) {
      yield { type: 'error', reason: 'no_key' };
      return;
    }
    const family = ENDPOINT_FAMILY[req.modelId];
    if (!family) {
      yield { type: 'error', reason: 'bad_request', detail: `no fal endpoint for ${req.modelId}` };
      return;
    }

    const { path, input } = planFalRequest(req, family, DIALECT[req.modelId] ?? 'seedance');
    const headers = { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };

    // 1. SUBMIT — returns immediately with a job handle.
    let submitted: Submitted | null = null;
    try {
      const res = await fetch(`https://queue.fal.run/${path}`, { method: 'POST', headers, body: JSON.stringify(input) });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        console.warn(`[fal-video] ${path} ${res.status}: ${detail.slice(0, 300)}`);
        // fal answers a billing lock with a 403 AND the fix in plain language. Passing the provider's
        // own sentence through is the difference between "every model failed" and "top up at
        // fal.ai/dashboard/billing" — one sends you debugging, the other sends you to the answer.
        yield { type: 'error', reason: statusFrom(res.status), detail: providerMessage(detail) };
        return;
      }
      submitted = (await res.json().catch(() => null)) as Submitted | null;
    } catch {
      yield { type: 'error', reason: 'transport' };
      return;
    }
    if (!submitted?.request_id || !submitted.status_url) {
      yield { type: 'error', reason: 'unknown', detail: 'fal accepted the job but returned no handle' };
      return;
    }
    yield { type: 'queued', jobId: submitted.request_id };

    // 2. POLL — report movement so a multi-minute render never looks frozen. Time spent IN_QUEUE is
    // the provider's backlog, not this render, so it does not count toward the render limit — a
    // slow Friday night at fal must not read as "the render failed".
    const started = Date.now();
    let generatingSince = 0;
    let lastStage = '';
    for (;;) {
      const generatingFor = generatingSince ? Date.now() - generatingSince : 0;
      if (generatingFor > MAX_WAIT_MS || Date.now() - started > MAX_TOTAL_MS) {
        const mins = Math.round((generatingSince ? generatingFor : Date.now() - started) / 60000);
        yield {
          type: 'error',
          reason: 'timeout',
          detail: `${generatingSince ? 'still generating' : 'still queued'} after ${mins} minutes — fal request ${submitted.request_id} (${submitted.status_url})`,
        };
        return;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));

      let status: JobStatus | null = null;
      try {
        const res = await fetch(submitted.status_url, { headers: { Authorization: `Key ${key}` } });
        if (!res.ok) {
          if (res.status >= 500) continue; // a transient status blip is not a failed render
          yield { type: 'error', reason: statusFrom(res.status) };
          return;
        }
        status = (await res.json().catch(() => null)) as JobStatus | null;
      } catch {
        continue; // keep polling through a dropped connection
      }

      const state = status?.status ?? '';
      if (state === 'COMPLETED') break;
      if (state === 'IN_QUEUE' || state === 'IN_PROGRESS') {
        if (state === 'IN_PROGRESS' && !generatingSince) generatingSince = Date.now();
        const stage =
          state === 'IN_QUEUE'
            ? `Queued at fal${status?.queue_position != null ? ` · position ${status.queue_position}` : ''}`
            : 'Generating…';
        if (stage !== lastStage) {
          lastStage = stage;
          yield { type: 'progress', stage };
        }
        continue;
      }
      // A failed job knows WHY, and the reason lives on the response endpoint rather than the status
      // one. Reporting a bare status here sends you hunting for an adapter bug when the truth is
      // usually concrete (an unreachable reference image, a moderated prompt). Ask, then say.
      const detail = await this.failureDetail(submitted.response_url, key);
      console.warn(`[fal-video] ${path} job ${state || 'failed'}: ${detail || '(no detail)'}`);
      yield {
        type: 'error',
        reason: /moderat|safety|nsfw|policy/i.test(detail) ? 'moderated' : 'unknown',
        detail: detail || `fal reported status ${state || 'unknown'}`,
      };
      return;
    }

    // 3. COLLECT.
    let result: JobResult | null = null;
    try {
      const res = await fetch(submitted.response_url ?? submitted.status_url.replace(/\/status$/, ''), {
        headers: { Authorization: `Key ${key}` },
      });
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 300);
        console.warn(`[fal-video] ${path} result ${res.status}: ${body}`);
        yield { type: 'error', reason: statusFrom(res.status), detail: providerMessage(body) };
        return;
      }
      result = (await res.json().catch(() => null)) as JobResult | null;
    } catch {
      yield { type: 'error', reason: 'transport' };
      return;
    }

    // A job can finish "successfully" and still hand back a validation error — fal marks the request
    // COMPLETED and puts a 422 body on the response. Without this the adapter reported a bare
    // 'bad_request' and the actual message ("multi_prompt[0] should be an object") was discarded.
    const failure = (result as { detail?: unknown } | null)?.detail;
    if (failure) {
      const detail = typeof failure === 'string' ? failure.slice(0, 300) : providerMessage(JSON.stringify({ detail: failure })) ?? '';
      // A content-policy rejection is NOT a malformed request, and calling it one sends you hunting
      // for an adapter bug. Seen live: Seedance refusing its own GENERATED AUDIO as a potential
      // copyright violation — nothing wrong with the request at all.
      const moderated = /content_policy|moderat|safety|nsfw|sensitive content|copyright/i.test(detail);
      console.warn(`[fal-video] ${path} ${moderated ? 'refused on content policy' : 'rejected the input'}: ${detail}`);
      yield { type: 'error', reason: moderated ? 'moderated' : 'bad_request', detail };
      return;
    }

    const urls = [result?.video?.url, ...(result?.videos ?? []).map((v) => v?.url)].filter(
      (u): u is string => typeof u === 'string' && u.length > 0,
    );
    if (urls.length === 0) {
      yield { type: 'error', reason: 'unknown', detail: 'the job completed but returned no video' };
      return;
    }

    const clips: VideoClip[] = [];
    let index = 0;
    for (const url of urls) {
      const clip: VideoClip = { url, durationSec: req.durationSec, hasAudio: req.audio ?? undefined };
      clips.push(clip);
      yield { type: 'clip', clip, index: index++ };
    }

    const perSec = COST_PER_SEC[req.resolution ?? '720p'] ?? COST_PER_SEC['720p'];
    yield { type: 'done', clips, costUsd: Number((perSec * (req.durationSec ?? 5) * clips.length).toFixed(3)) };
  }
}

registerVideoExecutor(new FalVideoExecutor());
