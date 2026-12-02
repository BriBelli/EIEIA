import { getModel } from '../../../lib/engine/model-registry';
import { getDb } from '../../../lib/db';
import { getLiveCatalog } from '../../../lib/agents/live-catalog';
import { readReferences } from '../../../lib/engine/reference-understanding';
import { describeModelUse, inputsFrom, type ModelReferenceChoice, type ReferenceRead } from '../../../lib/engine/reference-choices';

export const runtime = 'nodejs';

/**
 * POST /api/reference-plan — what EACH selected model will do with the attached references.
 *
 * Body: { references: string[]; models: string[]; choices?: Record<modelId, ModelReferenceChoice> }
 * Returns: { reads: (ReferenceRead | null)[]; models: ModelReferenceView[] }
 *
 * The builder renders its reference panel from this — a row per model, and a form field only where a
 * real decision exists (which likeness Ideogram keeps; Recraft for the look or left out). The render
 * calls the same `planForModel`, so the panel is a preview of the request, not a guess at it.
 */
export async function POST(req: Request) {
  let body: { references?: unknown; reads?: unknown; models?: unknown; choices?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid JSON' }, { status: 400 });
  }
  const references = (Array.isArray(body.references) ? body.references : [])
    .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    .slice(0, 16);
  const modelIds = (Array.isArray(body.models) ? body.models : []).filter((m): m is string => typeof m === 'string').slice(0, 12);
  const choices = (body.choices && typeof body.choices === 'object' ? body.choices : {}) as Record<string, ModelReferenceChoice>;

  // A choice changed but the images didn't: the client sends back the reads it already has instead
  // of re-uploading every image. Views only ever refer to images by index.
  const given = Array.isArray(body.reads) ? body.reads.slice(0, 16).map(cleanRead) : null;
  if (references.length === 0 && !given?.length) return Response.json({ reads: [], models: [] });

  const reads = given?.length ? given : await readReferences(references);
  const live = await getLiveCatalog(await getDb()).catch(() => []);
  const byId = new Map(live.map((m) => [m.id, m]));
  const inputs = inputsFrom(references.length === reads.length ? references : reads.map((_, i) => `#${i}`), undefined, reads);

  const models = modelIds
    .map((id) => byId.get(id) ?? getModel(id))
    .filter((m): m is NonNullable<typeof m> => !!m)
    .map((m) => describeModelUse(m, inputs, choices[m.id]));

  return Response.json({ reads, models });
}

const KINDS = new Set(['person', 'animal', 'object', 'place', 'style']);
function cleanRead(x: unknown): ReferenceRead | null {
  const r = x as { kind?: unknown; name?: unknown } | null;
  if (!r || typeof r.name !== 'string' || typeof r.kind !== 'string' || !KINDS.has(r.kind)) return null;
  return { kind: r.kind as ReferenceRead['kind'], name: r.name.slice(0, 80) };
}
