import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword,
  signAuthToken,
  stripPassword,
  verifyAuthToken,
  verifyPassword,
} from './auth';

test('scrypt password hashing verifies matching password and rejects wrong password', () => {
  const hash = hashPassword('TacticalReadiness#2026');
  assert.ok(hash.includes(':'));
  assert.equal(verifyPassword('TacticalReadiness#2026', hash), true);
  assert.equal(verifyPassword('WrongPassword123', hash), false);
  assert.equal(verifyPassword('TacticalReadiness#2026', 'malformed-hash'), false);
});

test('HMAC-SHA256 Bearer token signs, verifies, and rejects tampered or expired tokens', () => {
  const token = signAuthToken({
    id: 'usr-1',
    name: 'CPT Sarah Vance',
    email: 'commander@militaryfit.local',
    role: 'commander',
    rank: 'O-3',
    createdAt: '2026-12-10T00:00:00.000Z',
  });

  const decoded = verifyAuthToken(token);
  assert.ok(decoded);
  assert.equal(decoded?.sub, 'usr-1');
  assert.equal(decoded?.role, 'commander');

  const tampered = `${token.slice(0, -3)}xyz`;
  assert.equal(verifyAuthToken(tampered), null);

  const expired = signAuthToken(
    {
      id: 'usr-2',
      name: 'Expired User',
      email: 'expired@militaryfit.local',
      role: 'instructor',
      rank: 'E-6',
      createdAt: '2026-12-10T00:00:00.000Z',
    },
    -5
  );
  assert.equal(verifyAuthToken(expired), null);
});

test('stripPassword omits passwordHash and faceDescriptor while exposing faceEnrolled boolean', () => {
  const safeWithFace = stripPassword({
    id: 'usr-face',
    name: 'SGT Alex Park',
    email: 'alex@unit.mil',
    role: 'instructor',
    rank: 'E-6',
    passwordHash: 'salt:secret',
    faceDescriptor: [0.1, 0.2, 0.3],
    faceEnrolledAt: '2026-12-10T00:00:00.000Z',
    createdAt: '2026-12-10T00:00:00.000Z',
  }) as unknown as Record<string, unknown>;

  assert.equal('passwordHash' in safeWithFace, false);
  assert.equal('faceDescriptor' in safeWithFace, false);
  assert.equal(safeWithFace.faceEnrolled, true);

  const safeWithoutFace = stripPassword({
    id: 'usr-noface',
    name: 'SGT Dana Cruz',
    email: 'dana@unit.mil',
    role: 'instructor',
    rank: 'E-5',
    passwordHash: 'salt:secret',
    createdAt: '2026-12-10T00:00:00.000Z',
  });
  assert.equal(safeWithoutFace.faceEnrolled, false);
});
