import crypto from 'node:crypto';
import { Redis } from 'ioredis';

export interface CacheLookupResult<T> {
  hit: boolean;
  value: T | null;
  source: 'redis' | 'memory' | 'none';
}

export interface CacheStatus {
  engine: 'redis' | 'memory-fallback';
  connected: boolean;
}

export function buildCacheKey(namespace: string, parts: Record<string, string | number | undefined> = {}): string {
  const entries = Object.entries(parts)
    .filter(([, v]) => v !== undefined && v !== '')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return entries.length > 0 ? `mfit:${namespace}:${entries.join('&')}` : `mfit:${namespace}`;
}

export function computeWeakEtag(payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const hash = crypto.createHash('sha256').update(serialized).digest('base64url').slice(0, 16);
  return `W/"${hash}"`;
}

interface MemoryEntry {
  serialized: string;
  expiresAt: number;
}

export class MemoryCacheStore {
  private readonly store = new Map<string, MemoryEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  public get<T>(key: string, now = Date.now()): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.store.delete(key);
      return null;
    }
    // Refresh recency for LRU behavior
    this.store.delete(key);
    this.store.set(key, entry);
    return JSON.parse(entry.serialized) as T;
  }

  public set(key: string, value: unknown, ttlSec: number, now = Date.now()): void {
    const expiresAt = now + Math.max(1, ttlSec) * 1000;
    const serialized = JSON.stringify(value);
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { serialized, expiresAt });
  }

  public invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public size(): number {
    return this.store.size;
  }
}

export class BackendCacheService {
  private redis: Redis | null = null;
  private redisReady = false;
  private readonly memory = new MemoryCacheStore(250);

  public async init(): Promise<void> {
    const redisUrl = (process.env.REDIS_URL ?? '').trim();
    if (!redisUrl) return;

    try {
      const client = new Redis(redisUrl, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 2000,
        retryStrategy: (times) => (times <= 2 ? Math.min(times * 300, 1000) : null),
      });

      client.on('ready', () => {
        this.redisReady = true;
      });
      client.on('close', () => {
        this.redisReady = false;
      });
      client.on('error', () => {
        this.redisReady = false;
      });

      await client.connect();
      await client.ping();
      this.redis = client;
      this.redisReady = true;
    } catch {
      this.redisReady = false;
      if (this.redis) {
        try {
          this.redis.disconnect();
        } catch {
          // ignore cleanup failure
        }
        this.redis = null;
      }
    }
  }

  public getStatus(): CacheStatus {
    if (this.redis && this.redisReady) {
      return { engine: 'redis', connected: true };
    }
    return { engine: 'memory-fallback', connected: true };
  }

  public async get<T>(key: string): Promise<CacheLookupResult<T>> {
    if (this.redis && this.redisReady) {
      try {
        const raw = await this.redis.get(key);
        if (raw !== null) {
          return { hit: true, value: JSON.parse(raw) as T, source: 'redis' };
        }
        return { hit: false, value: null, source: 'none' };
      } catch {
        this.redisReady = false;
      }
    }

    const mem = this.memory.get<T>(key);
    if (mem !== null) {
      return { hit: true, value: mem, source: 'memory' };
    }
    return { hit: false, value: null, source: 'none' };
  }

  public async set(key: string, value: unknown, ttlSec = 60): Promise<void> {
    this.memory.set(key, value, ttlSec);

    if (this.redis && this.redisReady) {
      try {
        await this.redis.set(key, JSON.stringify(value), 'EX', Math.max(1, ttlSec));
      } catch {
        this.redisReady = false;
      }
    }
  }

  public async invalidatePrefix(prefix = 'mfit:'): Promise<void> {
    this.memory.invalidatePrefix(prefix);

    if (this.redis && this.redisReady) {
      try {
        let cursor = '0';
        const matchPattern = `${prefix}*`;
        do {
          const [nextCursor, keys] = await this.redis.scan(
            cursor,
            'MATCH',
            matchPattern,
            'COUNT',
            100
          );
          cursor = nextCursor;
          if (keys.length > 0) {
            await this.redis.del(...keys);
          }
        } while (cursor !== '0');
      } catch {
        this.redisReady = false;
      }
    }
  }
}

export const cacheStore = new BackendCacheService();
