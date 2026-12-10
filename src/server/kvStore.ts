import fs from 'fs';
import os from 'os';
import path from 'path';

function getKvConfig(): { url: string; token: string } | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token };
}

export function hasRemoteKv(): boolean {
  return getKvConfig() !== null;
}

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.VERCEL ||
      process.env.VERCEL_ENV ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.NOW_REGION
  );
}

let cachedDataDir: string | null = null;

export function resolveDataDir(): string {
  if (cachedDataDir) return cachedDataDir;

  const tmpFallback = path.join(os.tmpdir(), 'resource-psgitech-data');
  if (isServerlessRuntime()) {
    cachedDataDir = tmpFallback;
    return cachedDataDir;
  }

  const localDataDir = path.resolve(process.cwd(), '.data');
  try {
    fs.mkdirSync(localDataDir, { recursive: true });
    fs.accessSync(localDataDir, fs.constants.W_OK);
    cachedDataDir = localDataDir;
  } catch {
    cachedDataDir = tmpFallback;
  }
  return cachedDataDir;
}

const pendingWrites = new Map<string, Promise<void>>();
const latestSeq = new Map<string, number>();

export async function loadRemoteJsonWithStatus<T>(key: string): Promise<{ ok: boolean; value: T | null }> {
  const cfg = getKvConfig();
  if (!cfg) return { ok: false, value: null };

  try {
    const res = await fetch(`${cfg.url}/get/${encodeURIComponent(key)}`, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ok: false, value: null };
    const data = (await res.json()) as { result?: unknown };
    if (data.result === null || data.result === undefined) return { ok: true, value: null };
    if (typeof data.result === 'string') {
      return { ok: true, value: JSON.parse(data.result) as T };
    }
    if (typeof data.result === 'object') {
      return { ok: true, value: data.result as T };
    }
    return { ok: true, value: null };
  } catch (err) {
    console.warn(`[RE:SOURCE KV] Failed to load remote key "${key}":`, err instanceof Error ? err.message : err);
    return { ok: false, value: null };
  }
}

export async function loadRemoteJson<T>(key: string): Promise<T | null> {
  const res = await loadRemoteJsonWithStatus<T>(key);
  return res.value;
}

export async function saveRemoteJsonNow(key: string, value: unknown): Promise<boolean> {
  const cfg = getKvConfig();
  if (!cfg) return true;

  const nextSeq = (latestSeq.get(key) || 0) + 1;
  latestSeq.set(key, nextSeq);

  const prev = pendingWrites.get(key) || Promise.resolve();
  const payload = JSON.stringify(value);
  let success = false;

  const task = prev
    .catch(() => undefined)
    .then(async () => {
      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['SET', key, payload]),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[RE:SOURCE KV] Immediate save failed for "${key}" (${res.status}): ${text.slice(0, 160)}`);
        success = false;
        return;
      }
      success = true;
    })
    .catch((err) => {
      console.warn(`[RE:SOURCE KV] Immediate save error for "${key}":`, err instanceof Error ? err.message : err);
      success = false;
    });

  pendingWrites.set(key, task);
  await task;
  return success;
}

export async function hsetRemoteField(hashKey: string, field: string, value: unknown): Promise<boolean> {
  const cfg = getKvConfig();
  if (!cfg) return true;

  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['HSET', hashKey, field, JSON.stringify(value)]),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.warn(`[RE:SOURCE KV] HSET failed for "${hashKey}[${field}]" (${res.status}): ${text.slice(0, 160)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[RE:SOURCE KV] HSET error for "${hashKey}[${field}]":`, err instanceof Error ? err.message : err);
    return false;
  }
}

export async function hdelRemoteField(hashKey: string, field: string): Promise<boolean> {
  const cfg = getKvConfig();
  if (!cfg) return true;

  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['HDEL', hashKey, field]),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch (err) {
    console.warn(`[RE:SOURCE KV] HDEL error for "${hashKey}[${field}]":`, err instanceof Error ? err.message : err);
    return false;
  }
}

export async function hgetAllRemoteJsonWithStatus<T>(
  hashKey: string
): Promise<{ ok: boolean; value: Record<string, T> | null }> {
  const cfg = getKvConfig();
  if (!cfg) return { ok: false, value: null };

  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['HGETALL', hashKey]),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { ok: false, value: null };
    const data = (await res.json()) as { result?: unknown };
    if (!data.result) return { ok: true, value: {} };

    const out: Record<string, T> = {};
    if (Array.isArray(data.result)) {
      for (let i = 0; i + 1 < data.result.length; i += 2) {
        const k = String(data.result[i] || '');
        const rawVal = data.result[i + 1];
        if (!k || rawVal === null || rawVal === undefined) continue;
        try {
          out[k] = (typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal) as T;
        } catch {
          // Ignore malformed field JSON
        }
      }
      return { ok: true, value: out };
    }
    if (typeof data.result === 'object') {
      for (const [k, rawVal] of Object.entries(data.result as Record<string, unknown>)) {
        if (rawVal === null || rawVal === undefined) continue;
        try {
          out[k] = (typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal) as T;
        } catch {
          // Ignore malformed field JSON
        }
      }
      return { ok: true, value: out };
    }
    return { ok: true, value: {} };
  } catch (err) {
    console.warn(`[RE:SOURCE KV] HGETALL error for "${hashKey}":`, err instanceof Error ? err.message : err);
    return { ok: false, value: null };
  }
}

export async function hgetAllRemoteJson<T>(hashKey: string): Promise<Record<string, T> | null> {
  const res = await hgetAllRemoteJsonWithStatus<T>(hashKey);
  return res.value;
}

export function scheduleRemoteJsonSave(key: string, value: unknown): void {
  const cfg = getKvConfig();
  if (!cfg) return;

  const nextSeq = (latestSeq.get(key) || 0) + 1;
  latestSeq.set(key, nextSeq);

  const prev = pendingWrites.get(key) || Promise.resolve();
  const payload = JSON.stringify(value);

  const task = prev
    .catch(() => undefined)
    .then(async () => {
      // Skip intermediate stale snapshots if a newer write has already been queued
      if (latestSeq.get(key) !== nextSeq) return;

      const res = await fetch(cfg.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['SET', key, payload]),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.warn(`[RE:SOURCE KV] Remote save failed for "${key}" (${res.status}): ${text.slice(0, 160)}`);
      }
    })
    .catch((err) => {
      console.warn(`[RE:SOURCE KV] Remote save error for "${key}":`, err instanceof Error ? err.message : err);
    });

  pendingWrites.set(key, task);
}

export async function flushRemoteKvWrites(timeoutMs = 3500): Promise<void> {
  if (pendingWrites.size === 0) return;
  const tasks = Array.from(pendingWrites.values());
  await Promise.race([
    Promise.allSettled(tasks).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
