/**
 * Reference choices — the per-model answer the builder panel shows and the render sends. These pin
 * the family-portrait case that started it: 4 photos (mother, father, daughter, dog), nobody tagged
 * anything, 6 models picked. Pure; no network.
 * Run: `tsx --test src/lib/engine/__tests__/reference-choices.test.ts`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getModel } from '../model-registry';
import { describeModelUse, planForModel, roleForKind, inputsFrom, type ReferenceRead } from '../reference-choices';

const FAMILY: ReferenceRead[] = [
  { kind: 'person', name: 'woman with shoulder-length auburn hair' },
  { kind: 'person', name: 'bald man in a white shirt' },
  { kind: 'person', name: 'young girl with a white hair bow' },
  { kind: 'animal', name: 'white West Highland terrier' },
];
const family = () => inputsFrom(['mom', 'dad', 'girl', 'dog'], undefined, FAMILY);
const m = (id: string) => getModel(id)!;

test('people and pets are likenesses; a style sample is a look', () => {
  assert.equal(roleForKind('person'), 'character');
  assert.equal(roleForKind('animal'), 'character');
  assert.equal(roleForKind('style'), 'style');
  assert.equal(roleForKind('object'), 'object');
  assert.equal(roleForKind(undefined), 'general');
});

test('GPT Image uses all four and says it keeps each likeness — no question asked', () => {
  const v = describeModelUse(m('gpt-image-1.5'), family());
  assert.deepEqual(v.used, [0, 1, 2, 3]);
  assert.equal(v.decision, undefined);
  assert.equal(v.tone, 'good');
  assert.match(v.headline, /all 4 · keeps each likeness/);
});

test('Ideogram keeps ONE likeness and asks who — defaulting to the first person', () => {
  const v = describeModelUse(m('ideogram-v3'), family());
  assert.deepEqual(v.used, [0]);
  assert.equal(v.decision?.kind, 'pick');
  if (v.decision?.kind !== 'pick') return;
  assert.match(v.decision.prompt, /keeps one likeness\. Choose who/);
  assert.deepEqual(v.decision.options, [0, 1, 2, 3]);
  assert.equal(v.decision.max, 1);
  assert.match(v.dropped.find((d) => d.index === 3)!.why, /Not chosen — Ideogram 3\.0 takes 1/);
});

test('choosing the dog for Ideogram sends the dog to its character channel', () => {
  const mp = planForModel(m('ideogram-v3'), family(), { use: [3] });
  assert.deepEqual(mp.usedIndices, [3]);
  assert.equal(mp.plan.planned[0].param, 'character_reference_images');
});

test('a choice outside the options or over the cap is clamped, never trusted', () => {
  const mp = planForModel(m('ideogram-v3'), family(), { use: [9, 2, 1] });
  assert.deepEqual(mp.usedIndices, [2]);
  const fallback = planForModel(m('ideogram-v3'), family(), { use: [9] });
  assert.deepEqual(fallback.usedIndices, [0], 'nothing valid → the default');
});

test('Grok with four likenesses keeps 3 and asks who', () => {
  const v = describeModelUse(m('grok-imagine-image-2.0'), family());
  assert.equal(v.used.length, 3);
  assert.equal(v.decision?.kind, 'pick');
  if (v.decision?.kind === 'pick') {
    assert.equal(v.decision.max, 3);
    assert.match(v.decision.prompt, /keeps 3 likenesses\. Choose who/);
  }
  const chosen = planForModel(m('grok-imagine-image-2.0'), family(), { use: [3, 2, 1] });
  assert.deepEqual(chosen.usedIndices, [3, 2, 1]);
});

test('Recraft cannot keep a likeness: defaults to the look only, and can be left out', () => {
  const v = describeModelUse(m('recraft-v4.1'), family());
  assert.equal(v.decision?.kind, 'mode');
  if (v.decision?.kind === 'mode') {
    assert.equal(v.decision.selected, 'style');
    assert.deepEqual(v.decision.options.map((o) => o.id), ['style', 'skip']);
  }
  assert.equal(v.used.length, 4);
  const mp = planForModel(m('recraft-v4.1'), family());
  assert.ok(mp.plan.planned.every((p) => p.slotRole === 'style'), 'sent as style references → a style_id');

  const skipped = describeModelUse(m('recraft-v4.1'), family(), { mode: 'skip' });
  assert.equal(skipped.tone, 'off');
  assert.deepEqual(skipped.used, []);
});

test('Nano Banana Pro takes all four as likenesses', () => {
  const v = describeModelUse(m('gemini-3-pro-image'), family());
  assert.deepEqual(v.used, [0, 1, 2, 3]);
  assert.equal(v.decision, undefined);
});

test('when a model must drop some, likenesses outrank a style sample', () => {
  const refs = inputsFrom(['look', 'mom', 'dad', 'girl'], undefined, [{ kind: 'style', name: 'watercolor sample' }, ...FAMILY.slice(0, 3)]);
  const mp = planForModel(m('grok-imagine-image-2.0'), refs);
  assert.deepEqual(mp.usedIndices, [1, 2, 3], 'the three people, not the watercolor');
});

test('unread references still plan (as general) — a failed read never blocks a render', () => {
  const v = describeModelUse(m('gpt-image-1.5'), inputsFrom(['a', 'b']));
  assert.deepEqual(v.used, [0, 1]);
});

test('an explicit role still wins over the read (API callers, older threads)', () => {
  const refs = inputsFrom(['mom'], ['style'], [FAMILY[0]]);
  const mp = planForModel(m('ideogram-v3'), refs);
  assert.equal(mp.plan.planned[0].param, 'style_reference_images');
});

test('a model with no channel for a reference at all says so and asks nothing', () => {
  const charOnly = { ...m('ideogram-v3'), inputSlots: [{ param: 'character_reference_images', role: 'character' as const, label: 'Character reference', max: 1 }] };
  const v = describeModelUse(charOnly, inputsFrom(['look'], undefined, [{ kind: 'style', name: 'watercolor sample' }]));
  assert.deepEqual(v.used, []);
  assert.equal(v.decision, undefined);
  assert.equal(v.tone, 'off');
  assert.match(v.headline, /works from your prompt alone/);
});

test('an object Ideogram cannot reproduce is offered for the look — worded for objects, not faces', () => {
  const v = describeModelUse(m('ideogram-v3'), inputsFrom(['lamp'], undefined, [{ kind: 'object', name: 'brass desk lamp' }]));
  assert.equal(v.decision?.kind, 'mode');
  if (v.decision?.kind === 'mode') {
    assert.match(v.decision.prompt, /can't reproduce these exactly/);
    assert.match(v.decision.options[0].detail, /the subjects will not match/);
  }
});

// The real attachment: mother, dog, father-holding-daughter, and a cartoon STYLE sample (read live 2026-12-02).
const REAL: ReferenceRead[] = [
  { kind: 'person', name: 'woman with shoulder-length highlighted brown hair' },
  { kind: 'animal', name: 'white West Highland terrier in navy bandana' },
  { kind: 'person', name: 'family in white, man holding girl' },
  { kind: 'style', name: 'cartoon Thanksgiving pilgrim couple with four terriers' },
];
const real = () => inputsFrom(['mom', 'dog', 'dadgirl', 'cartoon'], undefined, REAL);

test('Ideogram with likenesses + a style sample: asks WHO only — the style goes to its style slot automatically', () => {
  const v = describeModelUse(m('ideogram-v3'), real());
  assert.equal(v.decision?.kind, 'pick');
  if (v.decision?.kind !== 'pick') return;
  assert.match(v.decision.prompt, /keeps one likeness\. Choose who/);
  assert.deepEqual(v.decision.options, [0, 1, 2], 'the people and the dog — never the cartoon');
  assert.ok(v.used.includes(3), 'the cartoon is used as the style');
  assert.match(v.headline, /Keeps one likeness \+ the style reference/);
  assert.deepEqual(v.decision.selected, [0], 'the who-picker shows only the chosen likeness, never the style image');

  const dog = planForModel(m('ideogram-v3'), real(), { use: [1] });
  const byParam = Object.fromEntries(dog.plan.planned.map((p) => [p.param, p.index]));
  assert.deepEqual(byParam, { character_reference_images: 1, style_reference_images: 3 });
});

test('Recraft with likenesses + a style sample uses the style one and says it cannot keep a likeness', () => {
  const v = describeModelUse(m('recraft-v4.1'), real());
  assert.deepEqual(v.used, [3]);
  assert.match(v.headline, /Uses 1 of 4 — can't keep a likeness/);
  assert.equal(v.decision, undefined);
});

test('Grok with 3 likenesses + a style sample: keeps the three likenesses, asks which 3 overall', () => {
  const v = describeModelUse(m('grok-imagine-image-2.0'), real());
  assert.deepEqual([...v.used].sort(), [0, 1, 2]);
  assert.equal(v.decision?.kind, 'pick');
  if (v.decision?.kind === 'pick') assert.match(v.decision.prompt, /takes 3 of these/);
});
