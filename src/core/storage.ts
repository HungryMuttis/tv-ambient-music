// localStorage + IndexedDB persistence helpers.
//
// Everything here is defensive: old TV browsers (and private/incognito modes)
// can throw on storage access, so every call is wrapped in try/catch.

import { createStore, del, entries, get, keys, set, values } from 'idb-keyval';
import {
  MAX_IDB_BYTES,
  MAX_IDB_TRACKS,
  ROOM_ID_PREFIX,
  TIME_SAVE_THROTTLE_MS,
} from '../config/defaults';
import type { PersistedQueueState } from './types';

// --- localStorage keys ---
const LOCAL_ROOM_ID = 'tv_room_id';
const LOCAL_PASSPHRASE_HASH = 'tv_passphrase_hash';
const LOCAL_QUEUE_STATE = 'tv_queue_state';
const LOCAL_REMOTE_ROOM_ID = 'remote_saved_room_id';
const REMOTE_PASSPHRASE_PREFIX = 'remote_saved_passphrase_';

// --- IndexedDB ---
const MEDIA_DB_NAME = 'tv_media_db';
const MEDIA_STORE_NAME = 'audio_blobs';

/** Value shape stored in the `audio_blobs` object store. */
export interface StoredAudio {
  blob: Blob;
  mimeType: string;
  size: number;
  createdAt: number;
}

/** idb-keyval store bound to the shared media database. */
const audioStore = createStore(MEDIA_DB_NAME, MEDIA_STORE_NAME);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Random, time-sortable id that works without `crypto.randomUUID()`. */
export function generateId(prefix = ''): string {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}${time}${rand}`;
}

function lsGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable or full — ignore */
  }
}

function lsRemove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** True when the error looks like an IndexedDB/storage quota failure. */
export function isQuotaError(err: unknown): boolean {
  if (!err) return false;
  const name = (err as { name?: string }).name;
  const code = (err as { code?: number }).code;
  const message = (err as { message?: string }).message ?? '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014 ||
    /quota/i.test(message)
  );
}

// ---------------------------------------------------------------------------
// TV room id & passphrase
// ---------------------------------------------------------------------------

/** Persistent TV room id, generated once on first boot. */
export function getRoomId(): string {
  const existing = lsGet(LOCAL_ROOM_ID);
  if (existing) return existing;
  const id = ROOM_ID_PREFIX + Math.random().toString(36).slice(2, 10);
  lsSet(LOCAL_ROOM_ID, id);
  return id;
}

/** Stored passphrase hash, or null when no passphrase has been set yet. */
export function getPassphraseHash(): string | null {
  return lsGet(LOCAL_PASSPHRASE_HASH);
}

/** Persist (or clear) the passphrase hash. */
export function setPassphraseHash(hash: string | null): void {
  if (hash === null) lsRemove(LOCAL_PASSPHRASE_HASH);
  else lsSet(LOCAL_PASSPHRASE_HASH, hash);
}

// ---------------------------------------------------------------------------
// Queue state persistence
// ---------------------------------------------------------------------------

/** Safe JSON parse of the persisted queue state. */
export function loadQueueState(): PersistedQueueState | null {
  const raw = lsGet(LOCAL_QUEUE_STATE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PersistedQueueState;
    if (!parsed || !Array.isArray(parsed.queue)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Write the full queue state immediately. */
export function saveQueueState(state: PersistedQueueState): void {
  try {
    lsSet(LOCAL_QUEUE_STATE, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

let timeThrottleTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTimeSec: number | null = null;
let lastTimeWrite = 0;

function writeTimeNow(): void {
  if (pendingTimeSec === null) return;
  const state = loadQueueState();
  if (state) {
    state.currentTimeSec = pendingTimeSec;
    saveQueueState(state);
  }
  pendingTimeSec = null;
  lastTimeWrite = Date.now();
}

/**
 * Throttled update of only `currentTimeSec`. Writes at most once every
 * TIME_SAVE_THROTTLE_MS, always flushing the most recent value.
 */
export function saveQueueTime(sec: number): void {
  pendingTimeSec = sec;
  const elapsed = Date.now() - lastTimeWrite;
  if (elapsed >= TIME_SAVE_THROTTLE_MS) {
    if (timeThrottleTimer !== null) {
      clearTimeout(timeThrottleTimer);
      timeThrottleTimer = null;
    }
    writeTimeNow();
    return;
  }
  if (timeThrottleTimer === null) {
    timeThrottleTimer = setTimeout(() => {
      timeThrottleTimer = null;
      writeTimeNow();
    }, TIME_SAVE_THROTTLE_MS - elapsed);
  }
}

/** Force any pending throttled time write to disk (used on unload/hide). */
export function flushQueueTime(): void {
  if (timeThrottleTimer !== null) {
    clearTimeout(timeThrottleTimer);
    timeThrottleTimer = null;
  }
  writeTimeNow();
}

// ---------------------------------------------------------------------------
// Remote (phone) saved room & passphrase
// ---------------------------------------------------------------------------

export function getSavedRoomId(): string | null {
  return lsGet(LOCAL_REMOTE_ROOM_ID);
}

export function setSavedRoomId(id: string): void {
  lsSet(LOCAL_REMOTE_ROOM_ID, id);
}

export function getRemoteSavedPassphrase(roomId: string): string | null {
  return lsGet(REMOTE_PASSPHRASE_PREFIX + roomId);
}

export function setRemoteSavedPassphrase(roomId: string, hash: string): void {
  lsSet(REMOTE_PASSPHRASE_PREFIX + roomId, hash);
}

export function clearRemoteSavedPassphrase(roomId: string): void {
  lsRemove(REMOTE_PASSPHRASE_PREFIX + roomId);
}

// ---------------------------------------------------------------------------
// IndexedDB audio blob store
// ---------------------------------------------------------------------------

export async function putAudio(trackId: string, blob: Blob, mimeType: string): Promise<void> {
  const record: StoredAudio = {
    blob,
    mimeType,
    size: blob.size,
    createdAt: Date.now(),
  };
  await set(trackId, record, audioStore);
}

export async function getAudio(
  trackId: string,
): Promise<{ blob: Blob; mimeType: string; size: number; createdAt: number } | undefined> {
  return get<StoredAudio>(trackId, audioStore);
}

export async function deleteAudio(trackId: string): Promise<void> {
  await del(trackId, audioStore);
}

export async function hasAudio(trackId: string): Promise<boolean> {
  const record = await get<StoredAudio>(trackId, audioStore);
  return record !== undefined;
}

export async function listAudioKeys(): Promise<string[]> {
  return keys<string>(audioStore);
}

export async function getAudioTotalSize(): Promise<number> {
  const all = await values<StoredAudio>(audioStore);
  let total = 0;
  for (const record of all) total += record?.size ?? 0;
  return total;
}

/**
 * Evict the oldest entries until both the byte and track-count caps are met.
 * Keys in `keepKeys` (e.g. items still referenced by the queue) are never evicted.
 */
export async function pruneAudio(
  keepKeys: string[],
  maxBytes: number = MAX_IDB_BYTES,
  maxTracks: number = MAX_IDB_TRACKS,
): Promise<void> {
  const all = await entries<string, StoredAudio>(audioStore);
  const keep = new Set(keepKeys);

  let totalBytes = 0;
  for (const [, record] of all) totalBytes += record?.size ?? 0;
  let count = all.length;

  if (totalBytes <= maxBytes && count <= maxTracks) return;

  const evictable = all
    .filter(([key]) => !keep.has(key))
    .sort((a, b) => (a[1]?.createdAt ?? 0) - (b[1]?.createdAt ?? 0));

  for (const [key, record] of evictable) {
    if (totalBytes <= maxBytes && count <= maxTracks) break;
    await del(key, audioStore);
    totalBytes -= record?.size ?? 0;
    count -= 1;
  }
}
