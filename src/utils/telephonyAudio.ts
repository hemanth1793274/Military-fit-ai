/**
 * Pure TypeScript ITU-T G.711 mu-law (PCMU, 8 kHz) <-> Gemini Live PCM16 (16 kHz / 24 kHz)
 * audio transcoding, E.164 mobile phone normalization, and Twilio Media Streams TwiML builder.
 * Zero native dependencies so it runs identically on Cloud Run and local Node.js.
 */

const MULAW_BIAS = 0x84; // 132
const MULAW_CLIP = 32635;

// Precompute 256-entry ITU-T G.711 mu-law decode lookup table for fast, constant-time decoding
const MULAW_DECODE_TABLE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const ulaw = ~i & 0xff;
  const sign = ulaw & 0x80;
  const exponent = (ulaw >> 4) & 0x07;
  const mantissa = ulaw & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  MULAW_DECODE_TABLE[i] = sign !== 0 ? -sample : sample;
}

/**
 * Decodes a single 8-bit ITU-T G.711 mu-law byte into a signed 16-bit linear PCM sample.
 */
export function mulawByteToPcm16(byte: number): number {
  return MULAW_DECODE_TABLE[byte & 0xff];
}

/**
 * Encodes a signed 16-bit linear PCM sample (-32768..32767) into an 8-bit ITU-T G.711 mu-law byte.
 */
export function pcm16ToMulawByte(sample: number): number {
  let sign = 0;
  let pcm = Math.round(sample);
  if (pcm < 0) {
    sign = 0x80;
    pcm = -pcm;
  }
  if (pcm > MULAW_CLIP) {
    pcm = MULAW_CLIP;
  }
  pcm += MULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; exponent > 0 && (pcm & expMask) === 0; exponent--, expMask >>= 1) {
    // find highest set bit
  }

  const mantissa = (pcm >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

/**
 * Transcodes Twilio Media Streams inbound audio (G.711 mu-law @ 8 kHz, base64)
 * into Gemini Live API input audio (signed 16-bit PCM little-endian @ 16 kHz, base64)
 * using 2x linear interpolation upsampling.
 */
export function transcodeMulaw8kToPcm16kBase64(mulawBase64: string): string {
  if (!mulawBase64) return '';
  const mulawBytes = Buffer.from(mulawBase64, 'base64');
  const inLen = mulawBytes.length;
  if (inLen === 0) return '';

  // 2x upsample: each 8kHz sample produces 2 samples at 16kHz (4 bytes in PCM16 LE)
  const outBuf = Buffer.allocUnsafe(inLen * 4);
  for (let i = 0; i < inLen; i++) {
    const s0 = MULAW_DECODE_TABLE[mulawBytes[i]];
    const s1 = i + 1 < inLen ? MULAW_DECODE_TABLE[mulawBytes[i + 1]] : s0;
    const mid = (s0 + s1) >> 1;

    const outOffset = i * 4;
    outBuf.writeInt16LE(s0, outOffset);
    outBuf.writeInt16LE(mid, outOffset + 2);
  }
  return outBuf.toString('base64');
}

/**
 * Transcodes Gemini Live API output audio (signed 16-bit PCM little-endian @ 24 kHz, base64)
 * into Twilio Media Streams outbound audio (G.711 mu-law @ 8 kHz, base64)
 * using a 3-tap box-filter anti-aliased 3:1 downsample.
 */
export function transcodePcm24kToMulaw8kBase64(pcm24kBase64: string): string {
  if (!pcm24kBase64) return '';
  const pcmBuf = Buffer.from(pcm24kBase64, 'base64');
  const sampleCount = Math.floor(pcmBuf.length / 2);
  const outCount = Math.floor(sampleCount / 3);
  if (outCount === 0) return '';

  const mulawOut = Buffer.allocUnsafe(outCount);
  for (let i = 0; i < outCount; i++) {
    const baseByte = i * 6; // 3 samples * 2 bytes
    const s0 = pcmBuf.readInt16LE(baseByte);
    const s1 = pcmBuf.readInt16LE(baseByte + 2);
    const s2 = pcmBuf.readInt16LE(baseByte + 4);
    const avg = Math.round((s0 + s1 + s2) / 3);
    mulawOut[i] = pcm16ToMulawByte(avg);
  }
  return mulawOut.toString('base64');
}

/**
 * Normalizes and validates an international E.164 mobile phone number (e.g. +919876543210, +15551234567).
 * Returns null if the number does not contain between 10 and 15 digits.
 */
export function normalizeE164PhoneNumber(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject alphabetic or injection characters
  if (/[^\d+\s\-().]/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (digits.startsWith('00') && digits.length >= 12) {
    return `+${digits.slice(2)}`;
  }
  return `+${digits}`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Builds XML-safe TwiML instructing Twilio to connect the answered mobile call
 * to our bidirectional Media Streams WebSocket backed by Gemini Live.
 */
export function buildTwilioStreamTwiml(params: {
  wsUrl: string;
  sessionId: string;
  sig: string;
  traineeName: string;
}): string {
  const safeUrl = escapeXml(params.wsUrl);
  const safeSession = escapeXml(params.sessionId);
  const safeSig = escapeXml(params.sig);
  const safeName = escapeXml(params.traineeName.slice(0, 80));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Connect>',
    `    <Stream url="${safeUrl}">`,
    `      <Parameter name="sessionId" value="${safeSession}" />`,
    `      <Parameter name="sig" value="${safeSig}" />`,
    `      <Parameter name="traineeName" value="${safeName}" />`,
    '    </Stream>',
    '  </Connect>',
    '</Response>',
  ].join('\n');
}
