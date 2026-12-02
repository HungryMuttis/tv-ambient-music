// Lightweight in-app diagnostics. Everything logged here is printed to the
// browser console *and* kept in a rolling buffer exposed as a Svelte store, so
// connection problems can be inspected directly on a phone that has no devtools.

import { writable } from 'svelte/store';

export interface DiagEntry {
  /** Epoch milliseconds. */
  t: number;
  scope: string;
  message: string;
}

const MAX_ENTRIES = 200;
const buffer: DiagEntry[] = [];

/** Rolling log (oldest first), rendered by the diagnostics panel. */
export const diagLogStore = writable<DiagEntry[]>([]);

/** Append a diagnostic line to the console and the on-screen buffer. */
export function diagLog(scope: string, message: string): void {
  const entry: DiagEntry = { t: Date.now(), scope, message };
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) buffer.splice(0, buffer.length - MAX_ENTRIES);
  diagLogStore.set(buffer.slice());
  try {
    // eslint-disable-next-line no-console
    console.log(`[tvam ${scope}] ${message}`);
  } catch {
    /* console unavailable — ignore */
  }
}

/** Live snapshot of the WebRTC connection, shown in the diagnostics panel. */
export interface ConnectionInfo {
  role: 'host' | 'client';
  /** This device's own signaling peer id (empty until registered). */
  peerId: string;
  /** The peer id we are trying to reach (the TV room id for clients). */
  targetId: string;
  /** PeerJS signaling socket state. */
  signaling: string;
  /** DataConnection state. */
  data: string;
  iceConnection: string;
  iceGathering: string;
  /** RTCPeerConnection.connectionState (may be undefined on old browsers). */
  connectionState: string;
  /** Compact summary of gathered ICE candidate types. */
  candidates: string;
  lastError: string;
}

export const connectionInfo = writable<ConnectionInfo>({
  role: 'client',
  peerId: '',
  targetId: '',
  signaling: 'idle',
  data: 'idle',
  iceConnection: '-',
  iceGathering: '-',
  connectionState: '-',
  candidates: '-',
  lastError: '',
});

export function updateConnectionInfo(patch: Partial<ConnectionInfo>): void {
  connectionInfo.update((info) => ({ ...info, ...patch }));
}
