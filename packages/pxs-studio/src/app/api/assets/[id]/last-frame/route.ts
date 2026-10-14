import { DEV_USER_ID, getDb, ingestMedia } from '../../../../../lib/db';
import { readMedia } from '../../../../../lib/db/media-store';
import { reachableVideoUrl } from '../../../../../lib/engine/adapters/fal-assemble';
import { extractFrame } from '../../../../../lib/engine/adapters/fal-frames';
import type { Asset } from '../../../../../lib/db/models';

export const runtime = 'nodejs';
export const maxDuration = 300;

/**
 * POST /api/assets/{id}/last-frame — the still a clip ENDS on, as an asset of its own.
 *
 * This is "continue from here". A clip that landed somewhere good — an angle the user likes more
 * than the plate they pinned — becomes the opening image of the next clip, so the next one opens
 * exactly where this one left off, no matter what the original plan said. The chain already does
 * this between shots; this hands the same move to the user, one clip at a time.
 *
 * The frame is persisted with the clip as its lineage, so the next clip's opening image is a real
 * asset that outlives the provider's temporary url.
 */
const newId = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const userId = (url.searchParams.get('user_id') ?? '').trim() || DEV_USER_ID;
  try {
    const db = await getDb();
    const clip = (await db.get('asset', id)) as Asset | null;
    if (!clip) return Response.json({ error: 'No such clip.' }, { status: 404 });
    if (clip.kind !== 'video') return Response.json({ error: 'Not a clip.' }, { status: 400 });
    const key = process.env.FAL_API_KEY;
    if (!key) return Response.json({ error: 'Frame extraction needs a fal key.' }, { status: 503 });

    // Our own file has to be reachable by the extractor — upload it, as assembly does.
    let bytes: Uint8Array | undefined;
    if (clip.url.startsWith('/api/media/')) {
      const stored = await readMedia(clip.url.slice('/api/media/'.length));
      if (!stored) return Response.json({ error: 'The clip file is missing.' }, { status: 410 });
      bytes = new Uint8Array(stored.bytes);
    }
    const reachable = await reachableVideoUrl({ url: clip.url, bytes, fileName: `${clip.id}.mp4` }, key);
    if (!reachable) return Response.json({ error: 'Could not upload the clip for frame extraction.' }, { status: 502 });

    const { frame, reason } = await extractFrame(reachable, 'last');
    if (!frame) return Response.json({ error: reason || 'Could not extract the last frame.' }, { status: 502 });

    const stored = await ingestMedia(frame.url);
    const now = Date.now();
    const asset: Asset = {
      id: newId('asset'),
      user_id: userId,
      category: 'asset',
      status: 'active',
      created_at: now,
      updated_at: now,
      kind: 'image',
      source: 'generated',
      retention: 'ephemeral',
      thread_id: clip.thread_id,
      interaction_id: clip.interaction_id,
      url: stored.url,
      model_label: 'Last frame',
      title: 'last-frame',
      // The clip it was taken from — the lineage that makes "continue from here" traceable.
      reference_asset_ids: [clip.id],
    };
    await db.put(asset);
    return Response.json({ assetId: asset.id, url: asset.url });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : 'Could not get the last frame.' }, { status: 500 });
  }
}
