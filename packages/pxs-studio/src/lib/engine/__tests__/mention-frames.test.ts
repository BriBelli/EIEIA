import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrameMentions, parseClock, framesToShot, placeFramesOnShots, describePinnedFrames } from '../mention-frames';

const plate = { name: 'plate1', dataUrl: 'data:1' };
const flame = { name: 'flame', dataUrl: 'data:2', assetId: 'a2' };

test('a bare mention is a reference; words after it decide the slot', () => {
  const f = parseFrameMentions('Use @plate1 for the look', [plate]);
  assert.equal(f[0]!.slot, 'reference');
  assert.equal(parseFrameMentions('@plate1 opening, then the pop', [plate])[0]!.slot, 'start');
  assert.equal(parseFrameMentions('open on @plate1 as opening', [plate])[0]!.slot, 'start');
  assert.equal(parseFrameMentions('land on @plate1 closing', [plate])[0]!.slot, 'end');
});

test('"at 0:04" pins a still at a second; 0:00 is the opening', () => {
  const [f] = parseFrameMentions('cruise, then @flame at 0:04 the pop', [flame]);
  assert.equal(f!.slot, 'key');
  assert.equal(f!.atSec, 4);
  assert.equal(f!.assetId, 'a2');
  assert.equal(parseFrameMentions('@flame at 4s', [flame])[0]!.atSec, 4);
  assert.equal(parseFrameMentions('@flame at 4.5', [flame])[0]!.atSec, 4.5);
  assert.equal(parseFrameMentions('@flame at 1:02', [flame])[0]!.atSec, 62);
  assert.equal(parseFrameMentions('@flame at 0:00', [flame])[0]!.slot, 'start');
});

test('an attachment that is never mentioned still rides as a reference', () => {
  const f = parseFrameMentions('no mentions here', [plate, flame]);
  assert.deepEqual(f.map((x) => x.slot), ['reference', 'reference']);
});

test('a name that is a prefix of another does not steal its mention', () => {
  const a = { name: 'car', dataUrl: 'd1' };
  const b = { name: 'carflame', dataUrl: 'd2' };
  const f = parseFrameMentions('@carflame at 0:03', [a, b]);
  assert.equal(f.find((x) => x.name === 'car')!.slot, 'reference');
  assert.equal(f.find((x) => x.name === 'carflame')!.atSec, 3);
});

test('parseClock reads clocks and seconds', () => {
  assert.equal(parseClock('0:04'), 4);
  assert.equal(parseClock('0:04.5'), 4.5);
  assert.equal(parseClock('7s'), 7);
  assert.equal(parseClock('7'), 7);
  assert.equal(parseClock('nope'), undefined);
});

test('framesToShot is the request shape, keyframes in time order', () => {
  const shot = framesToShot([
    { url: 'k2', name: 'b', slot: 'key', atSec: 7 },
    { url: 'o', name: 'a', slot: 'start', atSec: 0 },
    { url: 'k1', name: 'c', slot: 'key', atSec: 4 },
    { url: 'r', name: 'd', slot: 'reference' },
    { url: 'e', name: 'e', slot: 'end' },
  ]);
  assert.equal(shot.startFrame, 'o');
  assert.equal(shot.endFrame, 'e');
  assert.deepEqual(shot.keyframes, [{ url: 'k1', atSec: 4 }, { url: 'k2', atSec: 7 }]);
  assert.deepEqual(shot.references, ['r']);
});

test('a still at an absolute second lands on the shot that contains it, at the second inside it', () => {
  const shots = [{ prompt: 'cruise', durationSec: 5 }, { prompt: 'pop', durationSec: 4 }, { prompt: 'pull', durationSec: 6 }];
  const placed = placeFramesOnShots(shots, [{ url: 'f', atSec: 4 }, { url: 'g', atSec: 7 }], 'end', 5);
  assert.deepEqual(placed[0]!.keyframes, [{ url: 'f', atSec: 4 }]);
  assert.deepEqual(placed[1]!.keyframes, [{ url: 'g', atSec: 2 }]);
  assert.equal(placed[2]!.keyframes, undefined);
  assert.equal(placed[2]!.endFrame, 'end');
  assert.equal(placed[0]!.endFrame, undefined);
});

test('a still past the end is NOT dropped — it goes on the last shot, last usable second', () => {
  const placed = placeFramesOnShots([{ prompt: 'a', durationSec: 5 }, { prompt: 'b', durationSec: 5 }], [{ url: 'late', atSec: 30 }], undefined, 5);
  assert.deepEqual(placed[1]!.keyframes, [{ url: 'late', atSec: 4.75 }]);
});

test('a shot without a length uses the default when placing', () => {
  const placed = placeFramesOnShots([{ prompt: 'a' }, { prompt: 'b' }], [{ url: 'x', atSec: 6 }], undefined, 5);
  assert.deepEqual(placed[1]!.keyframes, [{ url: 'x', atSec: 1 }]);
});

test('the agent is told what is pinned, in words', () => {
  assert.equal(describePinnedFrames(undefined), '');
  assert.equal(describePinnedFrames({}), '');
  const line = describePinnedFrames({ startFrame: 'o', keyframes: [{ atSec: 4 }], references: ['r'] });
  assert.match(line, /OPENING still/);
  assert.match(line, /pinned at 4s/);
  assert.match(line, /1 reference image guiding/);
});
