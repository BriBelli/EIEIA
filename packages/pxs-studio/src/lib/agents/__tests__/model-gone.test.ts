/** The provider sentences that mean "this model id is no longer served" — and the ones that don't. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_GONE } from '../model-maintenance';

test('recognises a provider saying the model is gone (incl. dotted version ids)', () => {
  for (const s of [
    "The model 'gpt-image-1.5' does not exist.",
    '{\n  "error": {\n    "message": "The model \'gpt-image-1.5\' does not exist.",',
    'model_not_found',
    'Model gemini-2.5-flash-image has been deprecated',
    'models/foo-1.2 is not found for API version v1beta — model not found',
  ]) assert.ok(MODEL_GONE.test(s), s);
});

test('does not fire on ordinary failures', () => {
  for (const s of [
    'You exceeded your current quota, please check your plan and billing details.',
    'Invalid size: must be one of 1024x1024',
    'Your request was rejected as a result of our safety system.',
    'Duplicate parameter: image',
  ]) assert.ok(!MODEL_GONE.test(s), s);
});
