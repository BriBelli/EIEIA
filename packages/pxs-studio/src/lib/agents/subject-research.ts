/**
 * Subject research — the agent learns how the THING in the brief actually behaves, at plan time.
 *
 * A brief names a subject: "2008 Gallardo Spyder with straight pipes", a Ducati Panigale, a Cessna
 * 172, a Clydesdale. How it accelerates, what it sounds like, what it visibly does under power, and
 * what it does NOT do are facts about the world — and facts about the world are RESEARCHED, never
 * hand-typed into a skill file. A shard that says "a supercar digs down" is wrong for a muscle car,
 * a rally car and a truck, and it rots the day the next subject arrives.
 *
 * So: when a brief has a concrete subject, this looks it up (Tavily), distills the motion-relevant
 * facts with the shot's intent in mind, and hands the agent a short grounded brief — with sources.
 * Cached per subject so the second Lamborghini shot is free. No key, no results, no distillation →
 * nothing is injected and the agent plans as before; research degrades to "unverified", never to a
 * crash or an invented fact.
 *
 * Pure parts (queries, key, prompt text, JSON parsing) are exported and tested; the network and
 * model calls come in as deps.
 */

import type { Repository } from '../db/repository';
import type { SubjectBriefRecord } from '../db/models';
import type { WebResult } from './model-agent/tavily';

export interface SubjectBrief {
  subject: string;
  /** Concrete, motion-relevant facts, each one sentence, grounded in the sources. */
  facts: string[];
  sources: { title: string; url: string }[];
  researchedAt: number;
  /** True when served from the cache rather than researched now. */
  cached?: boolean;
}

export interface SubjectResearchDeps {
  search: (query: string) => Promise<WebResult[]>;
  /** Distill the pages into facts. Returns [] when the sources do not support anything useful. */
  distill: (subject: string, goal: string, pages: WebResult[]) => Promise<string[]>;
  repo?: Repository;
  now?: () => number;
  /** How long a brief stays fresh. A car model's physics do not change weekly. */
  ttlMs?: number;
}

export const SUBJECT_BRIEF_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SYSTEM_USER = 'system';

/** The cache key: the subject, lower-cased, whitespace- and punctuation-collapsed. */
export function subjectKey(subject: string): string {
  return subject.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

/** Is this subject worth a lookup? Generic placeholders are not. */
export function isResearchable(subject: string | undefined): subject is string {
  const s = (subject ?? '').trim();
  if (s.length < 3) return false;
  return !/^(the )?(shot|scene|clip|video|image|it|something|a thing)$/i.test(s);
}

/** Two searches: how it moves and sounds; what it looks like doing it. Specific, not clever. */
export function subjectQueries(subject: string, goal: string): string[] {
  const s = subject.trim();
  const g = goal.trim().slice(0, 80);
  return [
    `${s} acceleration handling how it moves sound under power`,
    `${s} distinctive details appearance behavior ${g}`.trim(),
  ];
}

/** The JSON the distiller returns → a clean fact list (≤ 8, one line each, deduplicated). */
export function parseSubjectFacts(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { facts?: unknown }).facts) ? (raw as { facts: unknown[] }).facts : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of list) {
    if (typeof f !== 'string') continue;
    const t = f.replace(/\s+/g, ' ').trim();
    if (t.length < 8 || t.length > 240) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length === 8) break;
  }
  return out;
}

/** The line the agent reads. Sources are named so a wrong fact can be traced, not just doubted. */
export function subjectBriefPrompt(brief: SubjectBrief): string {
  if (brief.facts.length === 0) return '';
  const when = new Date(brief.researchedAt).toISOString().slice(0, 10);
  return (
    `THE SUBJECT — ${brief.subject} — what it actually does (researched ${when}${brief.cached ? ', cached' : ''}):\n` +
    brief.facts.map((f) => `- ${f}`).join('\n') +
    `\nWrite its motion as THESE facts, with numbers where they are given. Do not invent physics the sources do not state; if the brief asks for something the subject does not do, say so in the opener rather than rendering it.` +
    (brief.sources.length ? `\nSources: ${brief.sources.slice(0, 4).map((s) => s.url).join(' · ')}` : '')
  );
}

const recordId = (key: string) => `subject-${key}`;

/**
 * Research the subject, or serve it from the cache. Never throws.
 */
export async function researchSubject(
  frame: { subject?: string; goal: string },
  deps: SubjectResearchDeps,
): Promise<SubjectBrief | null> {
  if (!isResearchable(frame.subject)) return null;
  const subject = frame.subject.trim();
  const key = subjectKey(subject);
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? SUBJECT_BRIEF_TTL_MS;

  // Cache first — a subject is researched once, not once per shot.
  if (deps.repo) {
    try {
      const hit = (await deps.repo.get('subject_brief', recordId(key))) as SubjectBriefRecord | null;
      if (hit && now() - hit.researched_at < ttl && hit.facts.length > 0) {
        return { subject: hit.subject, facts: hit.facts, sources: hit.sources, researchedAt: hit.researched_at, cached: true };
      }
    } catch {
      /* a cache miss is a research, nothing more */
    }
  }

  let pages: WebResult[] = [];
  try {
    const results = await Promise.all(subjectQueries(subject, frame.goal).map((q) => deps.search(q)));
    const seen = new Set<string>();
    for (const r of results.flat()) {
      if (!r?.url || seen.has(r.url)) continue;
      seen.add(r.url);
      pages.push(r);
    }
    pages = pages.slice(0, 8);
  } catch {
    pages = [];
  }
  if (pages.length === 0) return null;

  let facts: string[] = [];
  try {
    facts = parseSubjectFacts(await deps.distill(subject, frame.goal, pages));
  } catch {
    facts = [];
  }
  if (facts.length === 0) return null;

  const brief: SubjectBrief = {
    subject,
    facts,
    sources: pages.map((p) => ({ title: p.title, url: p.url })).slice(0, 6),
    researchedAt: now(),
  };

  if (deps.repo) {
    try {
      const t = now();
      await deps.repo.put<SubjectBriefRecord>({
        id: recordId(key),
        category: 'subject_brief',
        user_id: SYSTEM_USER,
        status: 'active',
        created_at: t,
        updated_at: t,
        subject,
        facts,
        sources: brief.sources,
        researched_at: t,
      });
    } catch {
      /* a brief that fails to cache is still a brief */
    }
  }
  return brief;
}

/** The distiller's instructions — the only "craft" here, and it is a procedure, not a fact. */
export const SUBJECT_DISTILL_SYSTEM =
  'You extract facts about a SUBJECT for a filmmaker planning a shot of it. From the sources only, return JSON {"facts": string[]} ' +
  'with at most 8 one-sentence facts that matter ON SCREEN: how it moves (acceleration, weight transfer, what the body/wheels/surfaces ' +
  'visibly do under power or load), what it sounds like, distinctive visual details a viewer would notice, and what it does NOT do ' +
  '(common misconceptions). Prefer numbers when the sources give them. Omit anything the sources do not support. No prose, JSON only.';

/** The user message for the distiller. */
export function subjectDistillPrompt(subject: string, goal: string, pages: WebResult[]): string {
  const src = pages.map((p, i) => `[${i + 1}] ${p.title}\n${p.url}\n${p.content.slice(0, 2500)}`).join('\n\n');
  return `SUBJECT: ${subject}\nTHE SHOT: ${goal}\n\nSOURCES:\n${src}`;
}
