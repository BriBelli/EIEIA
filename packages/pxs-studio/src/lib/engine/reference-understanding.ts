/**
 * REFERENCE UNDERSTANDING — the system reads what each attached image IS, so the user never tags it.
 *
 * A person, a pet, a product, a place, or a style sample: that one fact decides which channel a
 * reference belongs in (Ideogram's character slot, Gemini's object pool, Recraft's style id…) and how
 * the prompt should name it ("Image 2: the white terrier — keep its likeness"). Asking the user to
 * label 52px thumbnails with CHR/STY was the wrong design — it made them learn the models.
 *
 * One vision call per NEW image, cached by content hash in memory and on disk beside the media store,
 * so the builder's live panel and the render share one read and a re-render costs nothing. Never
 * blocks: any failure returns null for that image and the image is treated as a general reference.
 */

import Anthropic from '@anthropic-ai/sdk';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AGENT_MODELS } from '../agents/model-config';
import { parseJsonResponse, responseText } from '../agents/model-agent/json-response';
import type { ReferenceKind, ReferenceRead } from './reference-choices';

const KINDS: readonly ReferenceKind[] = ['person', 'animal', 'object', 'place', 'style'];

const SYSTEM = `You label reference images a user attached for an image generator, so each one is used for the right job.

For each image, return its KIND and a short NAME.

KIND — what the user most plausibly wants KEPT from this image:
- "person": one main human (photo, drawing or character art) whose likeness should be kept.
- "animal": one main animal or creature whose likeness should be kept.
- "object": a specific product, vehicle, prop or garment to reproduce.
- "place": a location, room or landscape to use as the setting.
- "style": a look to borrow — artwork, a texture, a palette, a mood board — with no specific subject to keep.
If an image shows several people, pick "person" and describe the group.

NAME — 3 to 10 plain words describing what is visible, so the generator can tell images apart:
"woman with shoulder-length auburn hair", "white West Highland terrier", "young girl with a white hair bow".
Never guess who a person is, never use a real name, never describe ethnicity, age beyond child/adult, or attractiveness.

Respond with ONLY JSON: {"items":[{"image":1,"kind":"person","name":"..."}]}`;

const memo = new Map<string, ReferenceRead>();

async function cacheDir(): Promise<string> {
  const { MEDIA_DIR } = await import('../db/media-store');
  const dir = join(MEDIA_DIR, 'reads');
  await mkdir(dir, { recursive: true });
  return dir;
}

/** data: URL, our own /api/media path, or http(s) → bytes. */
async function loadBytes(ref: string): Promise<Buffer | null> {
  try {
    if (ref.startsWith('data:')) {
      const i = ref.indexOf(',');
      return i >= 0 ? Buffer.from(ref.slice(i + 1), 'base64') : null;
    }
    const { isStoredMedia, readMedia, MEDIA_URL_PREFIX } = await import('../db/media-store');
    if (isStoredMedia(ref)) {
      const m = await readMedia(ref.slice(ref.indexOf(MEDIA_URL_PREFIX) + MEDIA_URL_PREFIX.length));
      return m ? Buffer.from(m.bytes) : null;
    }
    if (/^https?:\/\//.test(ref)) {
      const res = await fetch(ref);
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    }
  } catch {
    /* fall through */
  }
  return null;
}

const isRead = (x: unknown): x is ReferenceRead =>
  !!x && typeof (x as ReferenceRead).name === 'string' && KINDS.includes((x as ReferenceRead).kind);

/**
 * Read every reference. Index-aligned with `refs`; null where an image could not be read.
 */
export async function readReferences(refs: string[], opts: { client?: Anthropic } = {}): Promise<(ReferenceRead | null)[]> {
  const out: (ReferenceRead | null)[] = refs.map(() => null);
  if (refs.length === 0) return out;

  const hashes: (string | null)[] = [];
  const pending: { i: number; hash: string; bytes: Buffer }[] = [];
  let dir: string | null = null;
  try {
    dir = await cacheDir();
  } catch {
    dir = null;
  }

  for (let i = 0; i < refs.length; i++) {
    const bytes = await loadBytes(refs[i]);
    if (!bytes) {
      hashes.push(null);
      continue;
    }
    const hash = createHash('sha256').update(bytes).digest('hex');
    hashes.push(hash);
    const hit = memo.get(hash);
    if (hit) {
      out[i] = hit;
      continue;
    }
    if (dir) {
      try {
        const disk = JSON.parse(await readFile(join(dir, `${hash}.json`), 'utf8'));
        if (isRead(disk)) {
          memo.set(hash, disk);
          out[i] = disk;
          continue;
        }
      } catch {
        /* not cached */
      }
    }
    // The same image attached twice is read once.
    if (!pending.some((p) => p.hash === hash)) pending.push({ i, hash, bytes });
  }

  if (pending.length > 0) {
    try {
      const images = await Promise.all(
        pending.map(async (p) => (await sharp(p.bytes).rotate().resize(768, 768, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()).toString('base64')),
      );
      const content: Anthropic.ContentBlockParam[] = [];
      images.forEach((data, k) => {
        content.push({ type: 'text', text: `Image ${k + 1}:` });
        content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } });
      });
      content.push({ type: 'text', text: `Label these ${images.length} image${images.length === 1 ? '' : 's'}.` });

      const client = opts.client ?? new Anthropic();
      const msg = await client.messages.create({
        model: AGENT_MODELS.vision,
        max_tokens: 4000,
        output_config: { effort: 'low' },
        system: SYSTEM,
        messages: [{ role: 'user', content }],
      } as unknown as Anthropic.MessageCreateParamsNonStreaming);

      const parsed = parseJsonResponse(responseText(msg));
      const items = Array.isArray(parsed?.items) ? (parsed!.items as Array<Record<string, unknown>>) : [];
      for (const it of items) {
        const k = Number(it.image) - 1;
        const p = pending[k];
        const kind = String(it.kind ?? '') as ReferenceKind;
        const name = String(it.name ?? '').trim().slice(0, 80);
        if (!p || !KINDS.includes(kind) || !name) continue;
        const read: ReferenceRead = { kind, name };
        memo.set(p.hash, read);
        if (dir) void writeFile(join(dir, `${p.hash}.json`), JSON.stringify(read)).catch(() => {});
      }
    } catch (err) {
      console.warn(`[reference-understanding] read failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  hashes.forEach((h, i) => {
    if (h && !out[i]) out[i] = memo.get(h) ?? null;
  });
  return out;
}
