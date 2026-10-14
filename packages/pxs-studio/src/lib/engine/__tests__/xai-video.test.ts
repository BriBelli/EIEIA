import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planXaiVideo } from '../adapters/xai-video';

const id = async (u: string | undefined) => u;
const base = { modelId: 'grok-imagine-video-1.5', prompt: 'the car pulls away', durationSec: 6 };

test('an anchored shot is ONE call: first frame, last frame, model, duration', async () => {
  const b = await planXaiVideo({ ...base, startFrame: 'https://x/a.png', endFrame: 'https://x/b.png' }, id);
  assert.equal(b.model, 'grok-imagine-video-1.5');
  assert.deepEqual(b.image, { url: 'https://x/a.png' });
  assert.deepEqual(b.last_frame, { url: 'https://x/b.png' });
  assert.equal(b.duration, 6);
});

test('mid-clip stills land inside the clip on a 1/3s grid; out-of-range ones are dropped', async () => {
  const b = await planXaiVideo({ ...base, keyframes: [{ url: 'k1', atSec: 2.1 }, { url: 'k2', atSec: 6 }, { url: 'k3', atSec: 0 }] }, id);
  assert.deepEqual(b.keyframes, [{ image: { url: 'k1' }, timestamp_s: 2 }]);
});

test('references are tagged after the first frame (<IMAGE_1>…) and the prompt holds identity', async () => {
  const b = await planXaiVideo({ ...base, startFrame: 'a', references: ['face', 'car'] }, id);
  assert.deepEqual(b.reference_images, [{ url: 'face' }, { url: 'car' }]);
  assert.match(String(b.prompt), /<IMAGE_1>; <IMAGE_2>/);
  const n = await planXaiVideo({ ...base, startFrame: 'a', references: ['face'], referenceNotes: ['the driver, no glasses'] }, id);
  assert.match(String(n.prompt), /<IMAGE_1> is the driver, no glasses/);
  assert.match(String(b.prompt), /identical face/);
});

test('1080p with pinned frames is asked as 720p, the reference ceiling — not rejected', async () => {
  const b = await planXaiVideo({ ...base, startFrame: 'a', endFrame: 'b', resolution: '1080p' }, id);
  assert.equal(b.resolution, '720p');
});

test('an unreachable still is left out, never sent as a localhost url', async () => {
  const b = await planXaiVideo({ ...base, startFrame: '/not/ours.png' });
  assert.equal(b.image, undefined);
});
