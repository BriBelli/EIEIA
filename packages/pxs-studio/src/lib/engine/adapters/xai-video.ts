/**
 * xAI video — Grok Imagine Video, DIRECT from the xAI API (not through a reseller).
 *
 * Why direct: xAI's own endpoint takes everything an anchored shot needs in ONE call — the first
 * frame (`image`), the last frame (`last_frame`), up to 4 mid-clip stills at a second
 * (`keyframes[].timestamp_s`), and up to 14 identity references tagged in the prompt as <IMAGE_n>.
 * The fal wrapper exposes only a start image. (docs.x.ai reference-to-video, verified 2026-10-13.)
 *
 *   POST /v1/videos/generations  → { request_id }
 *   GET  /v1/videos/{request_id} → { status: 'pending'|…|'done'|'failed'|'expired', video: { url } }
 *
 * Images may be public https, a data URI, or a Files id — so our own /api/media stills are sent as
 * data URIs read from the store, never as a localhost URL xAI cannot reach.
 */

import { registerVideoExecutor, type VideoEvent, type VideoExecutor, type VideoRequest } from '../video-executor';
import { withScript } from './fal-video';
import { readMedia } from '../../db/media-store';

const BASE = 'https://api.x.ai/v1';
const POLL_MS = 5000;
const MAX_WAIT_MS = 12 * 60 * 1000;
const MAX_KEYFRAMES = 4;
const MAX_REFERENCES = 14;

/** Registry id → the model name xAI expects. */
const MODEL: Record<string, string> = {
  'grok-imagine-video-1.5': 'grok-imagine-video-1.5',
};

/** A still xAI can fetch: https and data URIs pass through; our own media becomes a data URI. */
export async function reachable(url: string | undefined): Promise<string | undefined> {
  if (!url) return undefined;
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  const m = /\/api\/media\/([^?#]+)/.exec(url);
  if (!m) return undefined;
  const stored = await readMedia(m[1]!);
  return stored ? `data:${stored.contentType};base64,${stored.bytes.toString('base64')}` : undefined;
}

/**
 * The request body. Pure apart from `resolve`, so it is tested without the network.
 *
 * Tagging: with a first frame pinned, it is <IMAGE_0> and references start at <IMAGE_1>. The prompt
 * is told which tag is which person/thing so identity holds across the clip.
 */
export async function planXaiVideo(
  rawReq: VideoRequest,
  resolve: (u: string | undefined) => Promise<string | undefined> = reachable,
): Promise<Record<string, unknown>> {
  const req = withScript(rawReq);
  const body: Record<string, unknown> = {
    model: MODEL[req.modelId] ?? req.modelId,
    prompt: req.prompt,
    duration: Math.max(1, Math.min(15, Math.round(req.durationSec ?? 6))),
  };
  if (req.aspectRatio) body.aspect_ratio = req.aspectRatio;
  // Reference-to-video tops out at 720p; plain image/text-to-video goes higher. Ask for what the
  // request shape allows rather than letting the API reject the whole render.
  const hasRefs = (req.references ?? []).length > 0 || (req.keyframes ?? []).length > 0 || !!req.endFrame;
  if (req.resolution) body.resolution = hasRefs && req.resolution === '1080p' ? '720p' : req.resolution;

  const first = await resolve(req.startFrame);
  if (first) body.image = { url: first };
  const last = await resolve(req.endFrame);
  if (last) body.last_frame = { url: last };

  const duration = body.duration as number;
  const keys: { image: { url: string }; timestamp_s: number }[] = [];
  for (const k of (req.keyframes ?? []).slice(0, MAX_KEYFRAMES)) {
    const url = await resolve(k.url);
    // Must sit strictly inside the clip, on a 1/3-second grid.
    const t = Math.round(k.atSec * 3) / 3;
    if (url && t > 0 && t < duration) keys.push({ image: { url }, timestamp_s: Number(t.toFixed(3)) });
  }
  if (keys.length) body.keyframes = keys;

  const refs: { url: string }[] = [];
  for (const r of (req.references ?? []).slice(0, MAX_REFERENCES)) {
    const url = await resolve(r);
    if (url) refs.push({ url });
  }
  if (refs.length) {
    body.reference_images = refs;
    const offset = first ? 1 : 0;
    const notes = req.referenceNotes ?? [];
    const tags = refs.map((_, i) => `<IMAGE_${i + offset}>${notes[i] ? ` is ${notes[i]}` : ''}`).join('; ');
    body.prompt = `${req.prompt}\n\n${tags}. Keep each exactly as shown in every frame — identical face, hair, wardrobe and vehicle throughout.`;
  }
  return body;
}

class XaiVideoExecutor implements VideoExecutor {
  readonly provider = 'xai';

  isConfigured(): boolean {
    return !!process.env.XAI_API_KEY;
  }

  async *generate(req: VideoRequest): AsyncIterable<VideoEvent> {
    const key = process.env.XAI_API_KEY;
    if (!key) {
      yield { type: 'error', reason: 'no_key' };
      return;
    }
    const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
    const body = await planXaiVideo(req);

    let requestId = '';
    try {
      const res = await fetch(`${BASE}/videos/generations`, { method: 'POST', headers, body: JSON.stringify(body) });
      const text = await res.text().catch(() => '');
      if (!res.ok) {
        const detail = text.slice(0, 300);
        console.warn(`[xai-video] ${res.status}: ${detail}`);
        yield {
          type: 'error',
          reason: res.status === 429 ? 'rate_limited' : /moderat|safety|policy/i.test(detail) ? 'moderated' : res.status >= 500 ? 'transport' : 'bad_request',
          detail,
        };
        return;
      }
      requestId = (JSON.parse(text) as { request_id?: string }).request_id ?? '';
    } catch (err) {
      // Say WHAT dropped. A bare "transport" sent Brian hunting for a request bug when the request
      // was fine and the connection was not; the same body went through a minute later.
      const cause = (err as { cause?: { message?: string; code?: string } })?.cause;
      const detail = [err instanceof Error ? err.message : String(err), cause?.code, cause?.message].filter(Boolean).join(' — ');
      console.warn(`[xai-video] submit failed: ${detail}`);
      yield { type: 'error', reason: 'transport', detail: `The connection to xAI dropped while sending (${detail.slice(0, 160)}). Nothing was charged — press Render again.` };
      return;
    }
    if (!requestId) {
      yield { type: 'error', reason: 'unknown', detail: 'xAI accepted the request but returned no id' };
      return;
    }
    yield { type: 'queued', jobId: requestId };

    const started = Date.now();
    let lastStage = '';
    for (;;) {
      if (Date.now() - started > MAX_WAIT_MS) {
        yield { type: 'error', reason: 'timeout', detail: `no result after ${Math.round(MAX_WAIT_MS / 60000)} minutes` };
        return;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
      let job: { status?: string; video?: { url?: string; duration?: number }; error?: unknown } | null = null;
      try {
        const res = await fetch(`${BASE}/videos/${requestId}`, { headers: { Authorization: `Bearer ${key}` } });
        if (!res.ok) {
          if (res.status >= 500) continue;
          yield { type: 'error', reason: 'unknown', detail: (await res.text().catch(() => '')).slice(0, 300) };
          return;
        }
        job = await res.json();
      } catch {
        continue;
      }
      const status = job?.status ?? '';
      if (status === 'done' && job?.video?.url) {
        const clip = { url: job.video.url, durationSec: job.video.duration ?? (body.duration as number), hasAudio: true };
        yield { type: 'clip', clip, index: 0 };
        yield { type: 'done', clips: [clip] };
        return;
      }
      if (status === 'failed' || status === 'expired') {
        const detail = typeof job?.error === 'string' ? job.error : JSON.stringify(job?.error ?? status);
        yield { type: 'error', reason: /moderat|safety|policy/i.test(detail) ? 'moderated' : 'unknown', detail: detail.slice(0, 300) };
        return;
      }
      const stage = 'Generating…';
      if (stage !== lastStage) {
        lastStage = stage;
        yield { type: 'progress', stage };
      }
    }
  }
}

registerVideoExecutor(new XaiVideoExecutor());
