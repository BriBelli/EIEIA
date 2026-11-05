import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipDurations, planEditorRender, renderLabel, type EditorModel, type EditorSlot } from '../editor-plan';

const GROK: EditorModel = { maxDurationSec: 15, endFrame: true };
const FLUX: EditorModel = { maxDurationSec: 20, endFrame: false };

// The car, the fight-scene way: every consecutive pair of frames is one short clip.
const CAR: EditorSlot[] = [
  { url: 'cruise.jpg', note: 'steady cruise, then a hard downshift', durationSec: 5 },
  { url: 'flame.png', note: 'a single backfire pop, the flame dies out, the car pulls hard', durationSec: 5 },
  { url: 'cruise.jpg', note: 'settled at speed', durationSec: 5 },
];
const ON = [{ transition: true }, { transition: true }];

test('consecutive frames make a clip: start image → end image, the words are what happens between', () => {
  const plan = planEditorRender(CAR, ON, GROK, 'ctx');
  assert.equal(plan.beats.length, 2, 'three frames, two clips');
  const [a, b] = plan.beats;
  assert.equal(a!.startFrame, 'cruise.jpg');
  assert.equal(a!.endFrame, 'flame.png');
  assert.equal(b!.startFrame, 'flame.png');
  assert.equal(b!.endFrame, 'cruise.jpg');
  assert.equal(a!.prompt, 'steady cruise, then a hard downshift. ctx.');
});

test("a frame's duration is the length of the clip that leaves it; the last frame has none", () => {
  assert.deepEqual(clipDurations(CAR, 15), [5, 5]);
  assert.equal(planEditorRender(CAR, ON, GROK, '').totalSec, 10);
  const long = CAR.map((s) => ({ ...s, durationSec: 40 }));
  assert.deepEqual(clipDurations(long, 15), [15, 15], 'clamped to what the model takes');
});

test("the last clip is told what it ends on, from the end frame's words", () => {
  const plan = planEditorRender(CAR, ON, GROK, 'ctx');
  assert.equal(plan.beats[1]!.prompt, 'a single backfire pop, the flame dies out, the car pulls hard. Ends on settled at speed. ctx.');
  assert.doesNotMatch(plan.beats[0]!.prompt, /Ends on/, 'only the last clip');
});

test('transition words ride with the clip they describe; off adds nothing', () => {
  const on = planEditorRender(CAR, [{ transition: true, camera: 'drone eases behind the car' }, { transition: true }], GROK, '');
  assert.equal(on.beats[0]!.prompt, 'steady cruise, then a hard downshift. drone eases behind the car.');
  const off = planEditorRender(CAR, [{ transition: false, camera: 'ignored' }, { transition: true }], GROK, '');
  assert.equal(off.beats[0]!.prompt, 'steady cruise, then a hard downshift.');
  assert.equal(off.beats.length, 2, 'a switch never changes the clips');
});

test('a frame with no image: the clip before lands where it lands, the clip after opens on the bridged frame', () => {
  const slots: EditorSlot[] = [
    { url: 'a.png', note: 'cruise', durationSec: 4 },
    { url: '', note: 'the pop', durationSec: 3 },
    { url: 'c.png', note: 'pull away', durationSec: 5 },
    { url: 'd.png', note: '', durationSec: 1 },
  ];
  const plan = planEditorRender(slots, [{}, {}, {}], GROK, '');
  const [a, b, c] = plan.beats;
  assert.equal(a!.endFrame, undefined);
  assert.equal(b!.startFrame, undefined, 'bridged by the chain');
  assert.equal(b!.endFrame, 'c.png');
  assert.equal(c!.startFrame, 'c.png');
  assert.equal(c!.endFrame, 'd.png');
});

test('a model with no end-frame control gets the start image and the words only', () => {
  const plan = planEditorRender(CAR, ON, FLUX, '');
  assert.equal(plan.beats[0]!.startFrame, 'cruise.jpg');
  assert.equal(plan.beats[0]!.endFrame, undefined);
});

test('two frames is one clip; one frame is nothing', () => {
  const two = planEditorRender(CAR.slice(0, 2), [{}], GROK, 'ctx');
  assert.equal(two.beats.length, 1);
  assert.equal(two.beats[0]!.prompt, 'steady cruise, then a hard downshift. Ends on a single backfire pop, the flame dies out, the car pulls hard. ctx.');
  assert.equal(planEditorRender(CAR.slice(0, 1), [], GROK, '').beats.length, 0);
});

test('punctuation: each part ends once, never ".."', () => {
  const plan = planEditorRender([{ url: 'a', note: 'opens.', durationSec: 3 }, { url: 'b', note: 'ends!', durationSec: 1 }], [{ camera: 'push in.' }], GROK, 'ctx.');
  assert.equal(plan.beats[0]!.prompt, 'opens. push in. Ends on ends! ctx.');
});

test('the button always says the same thing', () => {
  assert.equal(renderLabel(planEditorRender(CAR, ON, GROK, '')), 'Render video');
  assert.equal(renderLabel(planEditorRender([], [], GROK, '')), 'Render video');
});
