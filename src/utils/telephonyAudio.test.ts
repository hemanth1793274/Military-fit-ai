import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTwilioStreamTwiml,
  escapeXml,
  mulawByteToPcm16,
  normalizeE164PhoneNumber,
  pcm16ToMulawByte,
  transcodeMulaw8kToPcm16kBase64,
  transcodePcm24kToMulaw8kBase64,
} from './telephonyAudio';

test('G.711 mu-law encode/decode round-trip preserves silence and waveform sign/magnitude', () => {
  const silenceMulaw = pcm16ToMulawByte(0);
  assert.equal(mulawByteToPcm16(silenceMulaw), 0);

  for (const sample of [-24000, -8000, -1000, 1000, 8000, 24000]) {
    const encoded = pcm16ToMulawByte(sample);
    const decoded = mulawByteToPcm16(encoded);
    assert.equal(Math.sign(decoded), Math.sign(sample));
    const relativeErr = Math.abs(decoded - sample) / Math.abs(sample);
    assert.ok(relativeErr < 0.08, `Expected <8% mu-law quantization error for ${sample}, got ${relativeErr}`);
  }
});

test('transcodeMulaw8kToPcm16kBase64 upsamples 8kHz mu-law frames cleanly to 16kHz PCM16', () => {
  // 160 bytes = 20ms at 8kHz mu-law -> 320 samples at 16kHz -> 640 bytes PCM16 LE
  const mulawFrame = Buffer.alloc(160);
  for (let i = 0; i < 160; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / 8000) * 14000);
    mulawFrame[i] = pcm16ToMulawByte(val);
  }

  const pcm16kB64 = transcodeMulaw8kToPcm16kBase64(mulawFrame.toString('base64'));
  const pcmBuf = Buffer.from(pcm16kB64, 'base64');
  assert.equal(pcmBuf.length, 640);

  // Verify peak amplitude is preserved in the upsampled PCM
  let maxAbs = 0;
  for (let i = 0; i < pcmBuf.length; i += 2) {
    maxAbs = Math.max(maxAbs, Math.abs(pcmBuf.readInt16LE(i)));
  }
  assert.ok(maxAbs > 12000 && maxAbs < 16000, `Unexpected upsampled peak amplitude: ${maxAbs}`);
});

test('transcodePcm24kToMulaw8kBase64 downsamples 24kHz PCM16 cleanly to 8kHz mu-law', () => {
  // 480 samples (960 bytes) = 20ms at 24kHz -> 160 bytes at 8kHz mu-law
  const pcm24k = Buffer.alloc(960);
  for (let i = 0; i < 480; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 16000);
    pcm24k.writeInt16LE(val, i * 2);
  }

  const mulawB64 = transcodePcm24kToMulaw8kBase64(pcm24k.toString('base64'));
  const mulawBuf = Buffer.from(mulawB64, 'base64');
  assert.equal(mulawBuf.length, 160);

  let maxDecoded = 0;
  for (let i = 0; i < mulawBuf.length; i++) {
    maxDecoded = Math.max(maxDecoded, Math.abs(mulawByteToPcm16(mulawBuf[i])));
  }
  assert.ok(maxDecoded > 13000 && maxDecoded < 18000, `Unexpected downsampled peak amplitude: ${maxDecoded}`);
});

test('normalizeE164PhoneNumber formats valid mobile numbers and rejects invalid/malicious inputs', () => {
  assert.equal(normalizeE164PhoneNumber('+91 98765-43210'), '+919876543210');
  assert.equal(normalizeE164PhoneNumber('1 (555) 234-5678'), '+15552345678');
  assert.equal(normalizeE164PhoneNumber('00447911123456'), '+447911123456');
  assert.equal(normalizeE164PhoneNumber('12345'), null);
  assert.equal(normalizeE164PhoneNumber('+1555<script>'), null);
  assert.equal(normalizeE164PhoneNumber(''), null);
});

test('buildTwilioStreamTwiml produces XML-escaped Connect Stream payload', () => {
  const xml = buildTwilioStreamTwiml({
    wsUrl: 'wss://example.run.app/api/agent/call/twilio/stream',
    sessionId: 'mcall-123',
    sig: 'abc&def',
    traineeName: 'SPC O\'Connor <Alpha>',
  });

  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<Stream url="wss://example.run.app/api/agent/call/twilio/stream">'));
  assert.ok(xml.includes('<Parameter name="sessionId" value="mcall-123" />'));
  assert.ok(xml.includes('<Parameter name="sig" value="abc&amp;def" />'));
  assert.ok(xml.includes('SPC O&apos;Connor &lt;Alpha&gt;'));
  assert.equal(escapeXml('<test>"&\''), '&lt;test&gt;&quot;&amp;&apos;');
});
