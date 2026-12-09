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

export async function loadRemoteJson<T>(key: string): Promise<T | null> {
  const cfg = getKvConfig();
  if (!cfg) return null;

  try {
    const res = await fetch(`${cfg.url}/get/${encodeURIComponent(key)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
      },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: unknown };
    if (data.result === null || data.result === undefined) return null;
    if (typeof data.result === 'string') {
      return JSON.parse(data.result) as T;
    }
    if (typeof data.result === 'object') {
      return data.result as T;
    }
    return null;
  } catch (err) {
    console.warn(`[RE:SOURCE KV] Failed to load remote key "${key}":`, err instanceof Error ? err.message : err);
    return null;
  }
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
