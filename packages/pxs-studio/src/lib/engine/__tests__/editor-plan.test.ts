import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planEditorRender, renderLabel, slotStarts, splitAtCuts, type EditorModel, type EditorSlot } from '../editor-plan';

const GROK: EditorModel = { keyframesMax: 4, maxDurationSec: 15, endFrame: true };
const KLING: EditorModel = { keyframesMax: null, maxDurationSec: 15, endFrame: true };
const FLUX: EditorModel = { keyframesMax: 10, maxDurationSec: 20, endFrame: false };

// The car: cruise · (no image) pop · flame · cruise — every slot plays.
const CAR: EditorSlot[] = [
  { url: 'cruise.jpg', note: 'steady cruise', durationSec: 4 },
  { url: '', note: 'hard downshift, a single backfire pop', durationSec: 2 },
  { url: 'flame.png', note: 'the flame dies out, the car pulls hard', durationSec: 6 },
  { url: 'cruise.jpg', note: 'settles', durationSec: 2 },
];
const ON = [{ transition: true }, { transition: true }, { transition: true }];

test('every slot has a duration and the total is their sum — the last slot plays too', () => {
  const plan = planEditorRender(CAR, ON, GROK, 'ctx');
  assert.equal(plan.totalSec, 14);
  assert.deepEqual(slotStarts(CAR), [0, 4, 6, 12]);
});

test('one generation on a keyframe model: first image opens, images are keyframes at their starts, last image lands AND holds', () => {
  const plan = planEditorRender(CAR, ON, GROK, 'ctx');
  assert.equal(plan.mode, 'one');
  assert.equal(plan.beats.length, 1);
  const b = plan.beats[0]!;
  assert.equal(b.durationSec, 14);
  assert.equal(b.startFrame, 'cruise.jpg');
  assert.equal(b.endFrame, 'cruise.jpg');
  // The empty slot contributes no keyframe; the flame lands at 0:06; the last image is a keyframe
  // at 0:12 so the ending HOLDS for its 2 seconds rather than being rushed to at 0:14.
  assert.deepEqual(b.keyframes, [{ url: 'flame.png', atSec: 6 }, { url: 'cruise.jpg', atSec: 12 }]);
  assert.equal(b.prompt, 'ctx');
});

test('the script: each slot speaks at its own second; the empty slot speaks too', () => {
  const b = planEditorRender(CAR, ON, GROK, 'ctx').beats[0]!;
  assert.deepEqual(b.timeline, [
    { atSec: 0, note: 'steady cruise' },
    { atSec: 4, note: 'hard downshift, a single backfire pop' },
    { atSec: 6, note: 'the flame dies out, the car pulls hard' },
    { atSec: 12, note: 'settles' },
  ]);
});

test('a transition with camera words rides on the slot it leaves', () => {
  const gaps = [{ transition: true, camera: 'drone eases to rear three-quarter' }, { transition: true }, { transition: true }];
  const b = planEditorRender(CAR, gaps, GROK, 'ctx').beats[0]!;
  assert.equal(b.timeline![0]!.note, 'steady cruise; camera: drone eases to rear three-quarter');
});

test('a transition that is OFF says nothing about the camera, even with words typed', () => {
  const gaps = [{ transition: false, camera: 'ignored' }, { transition: true }, { transition: true }];
  const b = planEditorRender(CAR, gaps, GROK, 'ctx').beats[0]!;
  // Slot 2 has no image, so there is no cut — just no camera words.
  assert.equal(b.timeline![0]!.note, 'steady cruise');
  assert.equal(planEditorRender(CAR, gaps, GROK, 'ctx').segments, 1);
});

test('a transition OFF before a frame WITH an image is a cut straight to it — rendered as separate generations, joined into one video', () => {
  const gaps = [{ transition: true }, { transition: false }, { transition: true }];
  assert.deepEqual(splitAtCuts(CAR, gaps), [{ from: 0, to: 1 }, { from: 2, to: 3 }]);
  const plan = planEditorRender(CAR, gaps, GROK, 'ctx');
  assert.equal(plan.mode, 'pieces');
  assert.equal(plan.beats.length, 2);
  assert.equal(plan.beats[0]!.durationSec, 6);
  assert.equal(plan.beats[0]!.startFrame, 'cruise.jpg');
  assert.equal(plan.beats[0]!.endFrame, undefined, 'the piece before a cut lands where it lands — slot 2 has no image');
  assert.equal(plan.beats[1]!.durationSec, 8);
  assert.equal(plan.beats[1]!.startFrame, 'flame.png');
  assert.equal(plan.beats[1]!.endFrame, 'cruise.jpg');
  assert.equal(renderLabel(plan), 'Render one 14s video', 'a cut never changes what the button promises: one video');
});

test('a model with no keyframes gets a chain: one clip per slot, each landing on the next image', () => {
  const plan = planEditorRender(CAR, ON, KLING, 'ctx');
  assert.equal(plan.mode, 'chain');
  assert.equal(plan.beats.length, 4);
  const [a, b, c, d] = plan.beats;
  assert.equal(a!.startFrame, 'cruise.jpg');
  assert.equal(a!.endFrame, undefined, 'slot 2 has no image to land on');
  assert.equal(b!.startFrame, undefined, 'the empty slot opens on the frame the previous clip ended on');
  assert.equal(b!.endFrame, 'flame.png');
  assert.equal(c!.startFrame, 'flame.png');
  assert.equal(c!.endFrame, 'cruise.jpg');
  assert.equal(d!.startFrame, 'cruise.jpg');
  assert.equal(d!.endFrame, undefined);
  assert.deepEqual(plan.beats.map((x) => x.durationSec), [4, 2, 6, 2]);
  assert.match(a!.prompt, /^Opens on: steady cruise\. Ends on: hard downshift, a single backfire pop\. ctx$/);
  assert.equal(renderLabel(plan), 'Render one 14s video');
});

test('two slots on a plain start/end model is ONE generation: start image → end image', () => {
  const two: EditorSlot[] = [{ url: 'a.png', note: 'a', durationSec: 5 }, { url: 'b.png', note: 'b', durationSec: 1 }];
  const plan = planEditorRender(two, [{ transition: true }], KLING, '');
  assert.equal(plan.mode, 'one');
  const b = plan.beats[0]!;
  assert.equal(b.durationSec, 6);
  assert.equal(b.startFrame, 'a.png');
  assert.equal(b.endFrame, 'b.png');
  assert.equal(b.keyframes, undefined, 'a model with no keyframes lands on the end frame, full stop');
  assert.equal(b.prompt, 'The scene unfolds as scripted.');
});

test('too long for one generation falls back to a chain', () => {
  const long = CAR.map((s) => ({ ...s, durationSec: 5 }));
  const plan = planEditorRender(long, ON, GROK, 'ctx');
  assert.equal(plan.totalSec, 20);
  assert.equal(plan.mode, 'chain');
  assert.equal(plan.beats.length, 4);
});

test('more mid images than the model takes falls back to a chain', () => {
  const many: EditorSlot[] = Array.from({ length: 7 }, (_, i) => ({ url: `${i}.png`, note: '', durationSec: 2 }));
  const plan = planEditorRender(many, many.slice(1).map(() => ({ transition: true })), GROK, '');
  assert.equal(plan.mode, 'chain');
});

test('a model with keyframes but no end frame reaches the last image as a keyframe', () => {
  const plan = planEditorRender(CAR, ON, FLUX, 'ctx');
  assert.equal(plan.mode, 'one');
  const b = plan.beats[0]!;
  assert.equal(b.endFrame, undefined);
  assert.deepEqual(b.keyframes, [{ url: 'flame.png', atSec: 6 }, { url: 'cruise.jpg', atSec: 12 }]);
});

test('a single slot is a single clip', () => {
  const plan = planEditorRender([{ url: 'a.png', note: 'hold', durationSec: 5 }], [], KLING, 'ctx');
  assert.equal(plan.beats.length, 1);
  assert.equal(plan.beats[0]!.startFrame, 'a.png');
  assert.equal(plan.beats[0]!.durationSec, 5);
  assert.equal(renderLabel(plan), 'Render one 5s video');
});

test('an empty row renders nothing', () => {
  const plan = planEditorRender([], [], GROK, '');
  assert.equal(plan.beats.length, 0);
  assert.equal(renderLabel(plan), 'Render');
});
