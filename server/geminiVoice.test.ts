import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAudioMimeType, resolveAgentVoiceName } from './geminiVoice.ts';

test('normalizeAudioMimeType strips codec params and normalizes mobile audio variants', () => {
  assert.equal(normalizeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(normalizeAudioMimeType('audio/x-m4a'), 'audio/mp4');
  assert.equal(normalizeAudioMimeType('audio/mp4; codecs="mp4a.40.2"'), 'audio/mp4');
  assert.equal(normalizeAudioMimeType('audio/x-wav'), 'audio/wav');
  assert.equal(normalizeAudioMimeType('application/octet-stream'), 'audio/webm');
});

test('resolveAgentVoiceName validates known Gemini prebuilt voices and defaults safely', () => {
  assert.equal(resolveAgentVoiceName('Charon'), 'Charon');
  assert.equal(resolveAgentVoiceName('Zephyr'), 'Zephyr');
  assert.equal(resolveAgentVoiceName('UnknownVoice'), 'Kore');
  assert.equal(resolveAgentVoiceName(undefined), 'Kore');
});
