import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  subjectKey,
  isResearchable,
  subjectQueries,
  parseSubjectFacts,
  subjectBriefPrompt,
  researchSubject,
  subjectDistillPrompt,
} from '../subject-research';
import type { WebResult } from '../model-agent/tavily';

const page = (url: string, title = 'p'): WebResult => ({ url, title, content: 'c'.repeat(50) });

test('the key is the subject, normalized', () => {
  assert.equal(subjectKey('2008 Lamborghini Gallardo Spyder (straight pipes)'), '2008-lamborghini-gallardo-spyder-straight-pipes');
  assert.equal(subjectKey('  Ducati   Panigale V4 '), 'ducati-panigale-v4');
});

test('placeholders are not researched; real subjects are', () => {
  assert.equal(isResearchable(undefined), false);
  assert.equal(isResearchable('the shot'), false);
  assert.equal(isResearchable('it'), false);
  assert.equal(isResearchable('Cessna 172'), true);
});

test('two specific queries, built from the subject and the shot', () => {
  const q = subjectQueries('Cessna 172', 'takeoff at dawn');
  assert.equal(q.length, 2);
  assert.match(q[0]!, /Cessna 172/);
  assert.match(q[1]!, /takeoff at dawn/);
});

test('facts are cleaned: strings only, one line, deduplicated, at most 8', () => {
  const facts = parseSubjectFacts({
    facts: ['  A fact   with  spaces ', 'a fact with spaces', 12, 'short', 'x'.repeat(300), ...Array.from({ length: 10 }, (_, i) => `Fact number ${i} about the subject`)],
  });
  assert.equal(facts[0], 'A fact with spaces');
  assert.equal(facts.length, 8);
  assert.ok(!facts.includes('short'));
  assert.deepEqual(parseSubjectFacts('nope'), []);
});

test('the prompt names the subject, lists facts, and cites sources', () => {
  const p = subjectBriefPrompt({ subject: 'Cessna 172', facts: ['Rotates at about 55 knots.'], sources: [{ title: 'POH', url: 'https://x/poh' }], researchedAt: Date.UTC(2026, 9, 10) });
  assert.match(p, /THE SUBJECT — Cessna 172/);
  assert.match(p, /researched 2026-10-10/);
  assert.match(p, /- Rotates at about 55 knots\./);
  assert.match(p, /Sources: https:\/\/x\/poh/);
  assert.equal(subjectBriefPrompt({ subject: 'x', facts: [], sources: [], researchedAt: 0 }), '');
});

test('research: searches, distills, dedupes pages, returns a brief with sources', async () => {
  const seen: string[] = [];
  const brief = await researchSubject(
    { subject: 'Cessna 172', goal: 'takeoff' },
    {
      search: async (q) => { seen.push(q); return [page('https://a'), page('https://b'), page('https://a')]; },
      distill: async (_s, _g, pages) => { assert.equal(pages.length, 2); return ['Rotates at about 55 knots.', 'Climbs at roughly 700 feet per minute.']; },
      now: () => 1000,
    },
  );
  assert.equal(seen.length, 2);
  assert.equal(brief?.facts.length, 2);
  assert.equal(brief?.sources.length, 2);
  assert.equal(brief?.researchedAt, 1000);
  assert.equal(brief?.cached, undefined);
});

test('research degrades to nothing — never throws — when search is empty or distillation fails', async () => {
  const none = await researchSubject({ subject: 'Cessna 172', goal: 'g' }, { search: async () => [], distill: async () => ['x'] });
  assert.equal(none, null);
  const bad = await researchSubject({ subject: 'Cessna 172', goal: 'g' }, { search: async () => [page('https://a')], distill: async () => { throw new Error('model down'); } });
  assert.equal(bad, null);
  const empty = await researchSubject({ subject: 'Cessna 172', goal: 'g' }, { search: async () => [page('https://a')], distill: async () => [] });
  assert.equal(empty, null);
});

test('research is cached per subject and served from the cache while fresh', async () => {
  const store = new Map<string, unknown>();
  const repo = {
    get: async (_c: string, id: string) => (store.get(id) as never) ?? null,
    put: async (r: { id: string }) => { store.set(r.id, r); return r as never; },
  } as unknown as import('../../db/repository').Repository;
  let searches = 0;
  const deps = {
    search: async () => { searches++; return [page('https://a')]; },
    distill: async () => ['A fact that is long enough.'],
    repo,
    now: () => 5000,
  };
  const first = await researchSubject({ subject: 'Cessna 172', goal: 'g' }, deps);
  const second = await researchSubject({ subject: 'cessna 172', goal: 'other shot' }, deps);
  assert.equal(searches, 2); // two queries, ONE research
  assert.equal(first?.cached, undefined);
  assert.equal(second?.cached, true);
  assert.deepEqual(second?.facts, first?.facts);
  // Stale → researched again.
  const third = await researchSubject({ subject: 'Cessna 172', goal: 'g' }, { ...deps, now: () => 5000 + 31 * 24 * 3600 * 1000 });
  assert.equal(third?.cached, undefined);
  assert.equal(searches, 4);
});

test('the distill prompt carries the subject, the shot and numbered sources', () => {
  const p = subjectDistillPrompt('Cessna 172', 'takeoff', [page('https://a', 'POH')]);
  assert.match(p, /SUBJECT: Cessna 172/);
  assert.match(p, /THE SHOT: takeoff/);
  assert.match(p, /\[1\] POH\nhttps:\/\/a/);
});
