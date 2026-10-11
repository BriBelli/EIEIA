import { DEV_USER_ID, getDb } from '../../../lib/db';
import type { Sequence, SequenceItem } from '../../../lib/db/models';

export const runtime = 'nodejs';

/**
 * The Film section's cut, as a record.
 *
 *   GET  /api/sequences?thread_id=…   → the project's sequence (empty items if none yet)
 *   PUT  /api/sequences { thread_id, items, title? } → upsert
 *
 * One sequence per project, id `sequence-<thread_id>`, so a PUT is idempotent and the client never
 * has to know whether it is creating or updating. Reorder / remove / transition text are all just
 * the next PUT — none of it renders anything, so none of it is gated.
 */
const idFor = (threadId: string) => `sequence-${threadId}`;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const threadId = (url.searchParams.get('thread_id') ?? '').trim();
  if (!threadId) return Response.json({ error: 'thread_id is required.' }, { status: 400 });
  try {
    const db = await getDb();
    const seq = (await db.get('sequence', idFor(threadId))) as Sequence | null;
    return Response.json({ sequence: seq ? { items: seq.items, title: seq.title, updatedAt: seq.updated_at } : { items: [] } });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : 'Could not read the sequence.' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    thread_id?: string;
    user_id?: string;
    title?: string;
    items?: { clipAssetId?: string; transition?: string }[];
  };
  const threadId = (body.thread_id ?? '').trim();
  if (!threadId) return Response.json({ error: 'thread_id is required.' }, { status: 400 });
  const userId = (body.user_id ?? '').trim() || DEV_USER_ID;
  const items: SequenceItem[] = (body.items ?? [])
    .filter((i): i is { clipAssetId: string; transition?: string } => typeof i?.clipAssetId === 'string' && i.clipAssetId.length > 0)
    .map((i) => ({ clipAssetId: i.clipAssetId, ...(i.transition?.trim() ? { transition: i.transition.trim() } : {}) }));

  try {
    const db = await getDb();
    const now = Date.now();
    const existing = (await db.get('sequence', idFor(threadId))) as Sequence | null;
    const seq: Sequence = {
      id: idFor(threadId),
      category: 'sequence',
      user_id: existing?.user_id ?? userId,
      status: 'active',
      created_at: existing?.created_at ?? now,
      updated_at: now,
      thread_id: threadId,
      items,
      ...(body.title?.trim() ? { title: body.title.trim() } : existing?.title ? { title: existing.title } : {}),
    };
    await db.put(seq);
    return Response.json({ ok: true, updatedAt: now });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : 'Could not save the sequence.' }, { status: 500 });
  }
}
