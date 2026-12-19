import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCacheKey, computeWeakEtag, MemoryCacheStore } from './cache.ts';

test('buildCacheKey produces deterministic sorted keys ignoring undefined/empty values', () => {
  const k1 = buildCacheKey('trainees', { tier: 'At Risk', platoon: 'Alpha', q: '' });
  const k2 = buildCacheKey('trainees', { platoon: 'Alpha', q: undefined, tier: 'At Risk' });
  assert.equal(k1, k2);
  assert.equal(k1, 'mfit:trainees:platoon=Alpha&tier=At%20Risk');
  assert.equal(buildCacheKey('overview'), 'mfit:overview');
});

test('computeWeakEtag produces stable weak ETag strings that change on mutation', () => {
  const e1 = computeWeakEtag({ avgReadiness: 72.4, count: 18 });
  const e2 = computeWeakEtag({ avgReadiness: 72.4, count: 18 });
  const e3 = computeWeakEtag({ avgReadiness: 73.1, count: 18 });
  assert.equal(e1, e2);
  assert.notEqual(e1, e3);
  assert.match(e1, /^W\/"[A-Za-z0-9_-]{16}"$/);
});

test('MemoryCacheStore enforces TTL expiration, LRU eviction, and prefix invalidation', () => {
  const store = new MemoryCacheStore(2);
  store.set('mfit:overview', { score: 80 }, 10, 1000);
  store.set('mfit:trainees', { list: [1, 2] }, 10, 1000);

  assert.deepEqual(store.get('mfit:overview', 5000), { score: 80 });
  assert.equal(store.get('mfit:overview', 12000), null);

  // Evicts least-recently used entry when exceeding maxEntries=2
  store.set('mfit:a', 1, 60, 13000);
  store.set('mfit:b', 2, 60, 13000);
  store.get('mfit:a', 13001); // refresh 'a', so 'b' becomes oldest
  store.set('mfit:c', 3, 60, 13002);
  assert.equal(store.get('mfit:b', 13003), null);
  assert.equal(store.get('mfit:a', 13003), 1);
  assert.equal(store.get('mfit:c', 13003), 3);

  const removed = store.invalidatePrefix('mfit:');
  assert.equal(removed, 2);
  assert.equal(store.size(), 0);
});
