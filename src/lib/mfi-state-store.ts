/**
 * MFI急変監視の状態永続化ストア。
 *
 * - KV_REST_API_URL + KV_REST_API_TOKEN が設定されていれば Upstash Redis で永続化
 * - 未設定時はインメモリにフォールバック（コールドスタートでリセット）
 *
 * 保存する状態:
 * - 急変イベント（TTL付き）
 * - 現在の監視状態
 * - 通知済みフラグ
 */

import { MfiStateEntry, SurgeEvent } from './mfi-types';

const KEY_MFI_STATE = 'mfi:state';
const KEY_MFI_SURGES = 'mfi:surges';
const KEY_MFI_NOTIFIED = 'mfi:notified';

function kvConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return { url, token };
}

async function redisGet(key: string): Promise<string | null> {
  const cfg = kvConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(`${cfg.url}/get/${key}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data as { result: string | null }).result;
  } catch {
    return null;
  }
}

async function redisSetex(key: string, ttl: number, value: string): Promise<boolean> {
  const cfg = kvConfig();
  if (!cfg) return false;
  try {
    const res = await fetch(`${cfg.url}/setex/${key}/${ttl}/${encodeURIComponent(value)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function redisDel(key: string): Promise<void> {
  const cfg = kvConfig();
  if (!cfg) return;
  try {
    await fetch(`${cfg.url}/del/${key}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
  } catch { /* ignore */ }
}

// In-memory fallback
let memState: MfiStateEntry | null = null;
let memSurges: SurgeEvent[] = [];
let memNotifiedIds = new Set<string>();

export async function saveState(state: MfiStateEntry, ttlSeconds = 7200): Promise<void> {
  memState = state;
  await redisSetex(KEY_MFI_STATE, ttlSeconds, JSON.stringify(state));
}

export async function loadState(): Promise<MfiStateEntry | null> {
  if (memState) return memState;
  const raw = await redisGet(KEY_MFI_STATE);
  if (!raw) return null;
  try {
    const state = JSON.parse(raw) as MfiStateEntry;
    memState = state;
    return state;
  } catch {
    return null;
  }
}

export async function clearState(): Promise<void> {
  memState = null;
  memSurges = [];
  memNotifiedIds.clear();
  await redisDel(KEY_MFI_STATE);
  await redisDel(KEY_MFI_SURGES);
  await redisDel(KEY_MFI_NOTIFIED);
}

export async function saveSurges(surges: SurgeEvent[], ttlSeconds = 7200): Promise<void> {
  memSurges = surges;
  await redisSetex(KEY_MFI_SURGES, ttlSeconds, JSON.stringify(surges));
}

export async function loadSurges(): Promise<SurgeEvent[]> {
  if (memSurges.length > 0) return memSurges;
  const raw = await redisGet(KEY_MFI_SURGES);
  if (!raw) return [];
  try {
    const surges = JSON.parse(raw) as SurgeEvent[];
    memSurges = surges;
    return surges;
  } catch {
    return [];
  }
}

export async function markNotified(surgeId: string): Promise<void> {
  memNotifiedIds.add(surgeId);
  const all = Array.from(memNotifiedIds);
  await redisSetex(KEY_MFI_NOTIFIED, 7200, JSON.stringify(all));
}

export async function isNotified(surgeId: string): Promise<boolean> {
  if (memNotifiedIds.has(surgeId)) return true;
  const raw = await redisGet(KEY_MFI_NOTIFIED);
  if (!raw) return false;
  try {
    const ids = JSON.parse(raw) as string[];
    memNotifiedIds = new Set(ids);
    return memNotifiedIds.has(surgeId);
  } catch {
    return false;
  }
}
