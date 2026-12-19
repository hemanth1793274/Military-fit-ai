import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendMobileCallTranscript,
  createMobileCallSession,
  getMobileCallSession,
  mapTwilioStatus,
  resolveTwilioCredentials,
  serializeMobileCallSession,
  signMobileSession,
  updateMobileCallStatus,
  verifyMobileSessionSignature,
} from './twilioVoiceBridge';
import type { TraineeCallBriefing } from '../src/utils/traineeCallBriefing';

const SAMPLE_BRIEFING: TraineeCallBriefing = {
  traineeId: 'trn-117',
  traineeName: 'PV2 Owen Kowalski',
  serviceId: 'MF-305',
  rank: 'E-2',
  platoon: 'Charlie',
  specialty: 'Infantry',
  readinessScore: 18.3,
  readinessTier: 'At Risk',
  injuryRiskPct: 40.8,
  clusterName: 'Remedial Conditioning',
  trendDelta: -2.1,
  phoneNumber: '+15552345678',
  metricsSummary: {
    pushups: '29 reps',
    situps: '38 reps',
    pullups: '3 reps',
    plank: '86s',
    run2Mile: '18:38',
    vo2Max: '37.2',
    bmi: '29.4',
    restingHr: '77 bpm',
    attendancePct: '73%',
  },
  optimizationMethods: [],
  systemInstruction: 'Confidential coaching system prompt',
  openingTrigger: 'Start call',
};

test('mobile call HMAC signatures verify valid sessions and reject tampering', () => {
  const sig = signMobileSession('mcall-abc123');
  assert.equal(verifyMobileSessionSignature('mcall-abc123', sig), true);
  assert.equal(verifyMobileSessionSignature('mcall-abc123', `${sig}x`), false);
  assert.equal(verifyMobileSessionSignature('mcall-other', sig), false);
  assert.equal(verifyMobileSessionSignature('', sig), false);
});

test('mobile call session tracks lifecycle, merges streaming transcript, and redacts private fields on serialize', () => {
  const session = createMobileCallSession({
    traineeId: 'trn-117',
    toNumber: '+15552345678',
    voiceName: 'Charon',
    focusTopic: 'Lower injury risk',
    briefing: SAMPLE_BRIEFING,
  });

  assert.ok(session.sessionId.startsWith('mcall-'));
  assert.equal(verifyMobileSessionSignature(session.sessionId, session.sig), true);
  assert.equal(getMobileCallSession(session.sessionId)?.status, 'initiating');

  updateMobileCallStatus(session.sessionId, 'ringing', { callSid: 'CA123456789' });
  updateMobileCallStatus(session.sessionId, 'in-progress');
  appendMobileCallTranscript(session.sessionId, 'agent', 'Kowalski, coach here.');
  appendMobileCallTranscript(session.sessionId, 'agent', 'Let us drop your injury risk.');
  appendMobileCallTranscript(session.sessionId, 'trainee', 'Sounds good, what drill first?');

  const serialized = serializeMobileCallSession(session);
  assert.equal(serialized.callSid, 'CA123456789');
  assert.equal(serialized.status, 'in-progress');
  assert.equal(serialized.transcript.length, 2);
  assert.equal(serialized.transcript[0].text, 'Kowalski, coach here. Let us drop your injury risk.');
  assert.equal(serialized.transcript[1].speaker, 'trainee');
  assert.equal('sig' in serialized, false);
  assert.equal('briefing' in serialized, false);
});

test('mapTwilioStatus maps Twilio carrier webhook statuses accurately', () => {
  assert.equal(mapTwilioStatus('queued'), 'initiating');
  assert.equal(mapTwilioStatus('ringing'), 'ringing');
  assert.equal(mapTwilioStatus('in-progress'), 'in-progress');
  assert.equal(mapTwilioStatus('completed'), 'completed');
  assert.equal(mapTwilioStatus('no-answer'), 'no-answer');
  assert.equal(mapTwilioStatus('busy'), 'busy');
  assert.equal(mapTwilioStatus('unknown-status'), null);
});

test('resolveTwilioCredentials supports Auth Token and API Key (SK...) + Secret and flags misplaced SK Account SID', () => {
  const tokenCreds = resolveTwilioCredentials({
    TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
    TWILIO_AUTH_TOKEN: 'dummy-auth-token',
    TWILIO_PHONE_NUMBER: '+15551234567',
  });
  assert.equal(tokenCreds.configured, true);
  assert.equal(tokenCreds.authMode, 'auth_token');
  assert.equal(
    tokenCreds.authHeader,
    Buffer.from('AC00000000000000000000000000000000:dummy-auth-token').toString('base64')
  );

  const apiKeyCreds = resolveTwilioCredentials({
    TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
    TWILIO_API_KEY_SID: 'SK00000000000000000000000000000000',
    TWILIO_API_KEY_SECRET: 'dummy-api-secret',
    TWILIO_PHONE_NUMBER: '+15551234567',
  });
  assert.equal(apiKeyCreds.configured, true);
  assert.equal(apiKeyCreds.authMode, 'api_key');
  assert.equal(
    apiKeyCreds.authHeader,
    Buffer.from('SK00000000000000000000000000000000:dummy-api-secret').toString('base64')
  );

  const misplacedSk = resolveTwilioCredentials({
    TWILIO_ACCOUNT_SID: 'SK00000000000000000000000000000000',
    TWILIO_AUTH_TOKEN: 'dummy-api-secret',
    TWILIO_PHONE_NUMBER: '+15551234567',
  });
  assert.equal(misplacedSk.configured, false);
  assert.equal(misplacedSk.diagnostics.hasValidAccountSidPrefix, false);
  assert.match(misplacedSk.error ?? '', /AC\.\.\./);

  const partialEnv = resolveTwilioCredentials({
    TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
  });
  assert.equal(partialEnv.configured, false);
  assert.equal(partialEnv.diagnostics.hasAccountSid, true);
  assert.equal(partialEnv.diagnostics.hasPhoneNumber, false);
  assert.equal(partialEnv.diagnostics.hasAuthToken, false);
});
