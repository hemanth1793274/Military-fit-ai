import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyMicrophoneError,
  detectLocalVoiceControlIntent,
  normalizeVoiceTranscript,
  sanitizeTextForSpeech,
  selectSupportedAudioMimeType,
} from './agentVoiceCommands';

test('normalizeVoiceTranscript strips optional wake prefixes and normalizes spacing', () => {
  assert.equal(
    normalizeVoiceTranscript('  Hey Agent,   show at-risk trainees  '),
    'show at-risk trainees'
  );
  assert.equal(
    normalizeVoiceTranscript('OK Autopilot: open pose studio'),
    'open pose studio'
  );
  assert.equal(
    normalizeVoiceTranscript('Open ML analytics'),
    'Open ML analytics'
  );
  assert.equal(normalizeVoiceTranscript('   '), '');
});

test('detectLocalVoiceControlIntent detects instant voice commands cleanly', () => {
  assert.equal(detectLocalVoiceControlIntent('Hey agent, stop listening.'), 'stop_listening');
  assert.equal(detectLocalVoiceControlIntent('Stand down'), 'stop_listening');
  assert.equal(detectLocalVoiceControlIntent('Abort!'), 'abort_execution');
  assert.equal(detectLocalVoiceControlIntent('Mute voice'), 'mute_voice');
  assert.equal(detectLocalVoiceControlIntent('Unmute'), 'unmute_voice');
  assert.equal(detectLocalVoiceControlIntent('Close agent'), 'close_agent');
  assert.equal(detectLocalVoiceControlIntent('Show Alpha platoon trainees'), null);
});

test('sanitizeTextForSpeech strips markdown symbols and trims cleanly at sentence boundaries', () => {
  assert.equal(
    sanitizeTextForSpeech('**Opening** `Pose Studio` • starting [squats](https://example.com).'),
    'Opening Pose Studio , starting squats.'
  );

  const longReply =
    'Unit readiness averages 62.0 across 19 trainees. Five trainees are Combat Ready right now. Nine trainees are flagged At Risk and require immediate intervention.';
  const trimmed = sanitizeTextForSpeech(longReply, 95);
  assert.equal(trimmed, 'Unit readiness averages 62.0 across 19 trainees. Five trainees are Combat Ready right now.');
});

test('selectSupportedAudioMimeType picks preferred browser recording format', () => {
  assert.equal(
    selectSupportedAudioMimeType((m) => m === 'audio/mp4'),
    'audio/mp4'
  );
  assert.equal(
    selectSupportedAudioMimeType((m) => m.startsWith('audio/webm')),
    'audio/webm;codecs=opus'
  );
  assert.equal(selectSupportedAudioMimeType(() => false), '');
});

test('classifyMicrophoneError maps permission, hardware, HTTPS, and busy mic errors accurately', () => {
  assert.equal(classifyMicrophoneError(null, { isSecureContext: false }).code, 'insecure_context');
  assert.equal(
    classifyMicrophoneError(null, { isSecureContext: true, hasMediaDevices: false }).code,
    'unsupported'
  );
  assert.equal(
    classifyMicrophoneError(Object.assign(new Error('denied'), { name: 'NotAllowedError' })).code,
    'permission_denied'
  );
  assert.equal(
    classifyMicrophoneError(Object.assign(new Error('missing'), { name: 'NotFoundError' })).code,
    'not_found'
  );
  assert.equal(
    classifyMicrophoneError(Object.assign(new Error('busy'), { name: 'NotReadableError' })).code,
    'in_use'
  );
  assert.equal(classifyMicrophoneError({ error: 'no-speech' }).code, 'no_speech');
});
