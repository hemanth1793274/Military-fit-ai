import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGmailRawMimeMessage,
  buildWhatsAppShareUrl,
  formatPosePerformanceReport,
  isValidEmailAddress,
  normalizeWhatsAppNumber,
} from './poseReport.ts';

test('normalizeWhatsAppNumber strips punctuation and enforces international digit bounds', () => {
  assert.equal(normalizeWhatsAppNumber('+1 (555) 234-5678'), '15552345678');
  assert.equal(normalizeWhatsAppNumber('0091 98765-43210'), '919876543210');
  assert.equal(normalizeWhatsAppNumber('12345'), '');
  assert.equal(normalizeWhatsAppNumber(''), '');
});

test('isValidEmailAddress validates standard addresses and blocks header injection', () => {
  assert.equal(isValidEmailAddress('trainee@gmail.com'), true);
  assert.equal(isValidEmailAddress('not-an-email'), false);
  assert.equal(isValidEmailAddress('a@b.com\r\nBcc: evil@example.com'), false);
});

test('formatPosePerformanceReport builds structured plain text and escaped HTML report', () => {
  const report = formatPosePerformanceReport({
    traineeName: 'SPC <Carlos> Mendez',
    serviceId: 'MF-105',
    platoon: 'Alpha',
    exercise: 'squats',
    reps: 18,
    durationSec: 42,
    avgFormScore: 92,
    mode: 'camera',
    cues: ['Full squat depth verified', 'Keep chest upright'],
    recordedAt: '2026-12-10T23:00:00.000Z',
    readinessScore: 84.5,
    readinessTier: 'Combat Ready',
    injuryRiskPct: 8.2,
  });

  assert.equal(report.performanceRating, 'Exemplary');
  assert.match(report.subject, /Squats/);
  assert.match(report.plainText, /Verified Output: 18 reps/);
  assert.match(report.plainText, /Form Quality Score: 92% \(Exemplary\)/);
  assert.match(report.htmlBody, /SPC &lt;Carlos&gt; Mendez/);
  assert.ok(!report.htmlBody.includes('<Carlos>'));
});

test('buildGmailRawMimeMessage produces valid base64url RFC 2822 payload without CRLF injection', () => {
  const raw = buildGmailRawMimeMessage({
    to: 'trainee@gmail.com',
    subject: 'Report\r\nBcc: attacker@evil.com',
    plainText: 'Hello trainee',
    htmlBody: '<p>Hello trainee</p>',
  });

  assert.ok(!raw.includes('+'));
  assert.ok(!raw.includes('/'));
  assert.ok(!raw.includes('='));

  const decoded = Buffer.from(
    raw.replace(/-/g, '+').replace(/_/g, '/'),
    'base64'
  ).toString('utf8');
  assert.match(decoded, /^To: trainee@gmail\.com\r\nSubject: Report Bcc: attacker@evil\.com\r\n/);
  assert.match(decoded, /Content-Type: multipart\/alternative/);
  assert.match(decoded, /Hello trainee/);
});

test('buildWhatsAppShareUrl encodes phone and message safely', () => {
  const url = buildWhatsAppShareUrl('+91 98765 43210', 'Squats: 20 reps\nForm: 94%');
  assert.equal(
    url,
    'https://wa.me/919876543210?text=Squats%3A%2020%20reps%0AForm%3A%2094%25'
  );
  assert.equal(buildWhatsAppShareUrl('invalid', 'Hi'), null);
});
