// WebRTC host (TV) & client (phone) logic: pairing, passphrase auth, remote
// control commands and chunked audio uploads.

import { Peer } from 'peerjs';
import type { DataConnection } from 'peerjs';
import {
  FILE_CHUNK_SIZE,
  MAX_IDB_BYTES,
  MAX_IDB_TRACKS,
  PEER_RECONNECT_BACKOFF_MS,
  STATE_SYNC_INTERVAL_MS,
} from '../config/defaults';
import { generateId, getPassphraseHash, isQuotaError, pruneAudio, putAudio, setPassphraseHash } from './storage';
import { diagLog, updateConnectionInfo } from './diagnostics';
import {
  acquireLocalNetworkAssist,
  localNetworkAssistActive,
  releaseLocalNetworkAssist,
  resolveIceServers,
} from './ice';
import type { PlayerEngine } from './playerEngine';
import type {
  HostMessage,
  PlaybackSnapshot,
  QueueItem,
  RemoteMessage,
  ToastLevel,
  TrackSource,
} from './types';

const UPLOAD_ACK_TIMEOUT_MS = 30000;
const MAX_TRANSFER_CHUNKS = 65536;
const AUTH_FAIL_RATE_LIMIT_MS = 1000;
/** Give the mic-permission prompt this long before connecting with mDNS only. */
const ASSIST_TIMEOUT_MS = 8000;

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

const VALID_SOURCES: TrackSource[] = ['builtin', 'indexeddb', 'youtube_video', 'youtube_playlist'];

function isTrackSource(value: unknown): value is TrackSource {
  return typeof value === 'string' && (VALID_SOURCES as string[]).includes(value);
}

/** Accept a QueueItem coming from the network only if it looks sane. */
function sanitizeQueueItem(value: unknown): QueueItem | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<QueueItem>;
  if (typeof item.id !== 'string' || typeof item.title !== 'string') return null;
  if (!isTrackSource(item.source) || typeof item.urlOrId !== 'string') return null;
  return {
    id: item.id,
    title: item.title,
    source: item.source,
    urlOrId: item.urlOrId,
    durationSec: typeof item.durationSec === 'number' ? item.durationSec : undefined,
    addedBy: typeof item.addedBy === 'string' ? item.addedBy : undefined,
    addedAt: typeof item.addedAt === 'number' ? item.addedAt : Date.now(),
  };
}

/** Normalize a received chunk payload to an ArrayBuffer. */
function toArrayBuffer(data: unknown): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView;
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }
  return null;
}

function backoffDelay(attempt: number): number {
  const schedule = PEER_RECONNECT_BACKOFF_MS;
  return schedule[Math.min(attempt, schedule.length - 1)];
}

// ---------------------------------------------------------------------------
// Connection diagnostics
// ---------------------------------------------------------------------------

type CandidateStats = RTCStats & {
  candidateType?: string;
  protocol?: string;
  address?: string;
  candidate?: string;
  port?: number;
  state?: string;
  nominated?: boolean;
  localCandidateId?: string;
  remoteCandidateId?: string;
};

/** Candidate address, falling back to the raw candidate line on old browsers. */
function candidateAddress(r: CandidateStats): string {
  const direct = (r.address ?? '').trim();
  if (direct) return direct;
  const raw = r.candidate ?? '';
  const match = raw.match(/^candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ/);
  return match ? match[1] : '';
}

/** Summarise the ICE candidate types gathered so far for a connection. */
async function summarizeCandidates(pc: RTCPeerConnection): Promise<string> {
  try {
    const stats = await pc.getStats();
    const counts = new Map<string, number>();
    stats.forEach((report) => {
      const r = report as CandidateStats;
      if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
        const side = r.type === 'local-candidate' ? 'local' : 'remote';
        const key = `${side}/${r.candidateType ?? '?'}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    });
    if (counts.size === 0) return 'none yet';
    return [...counts.entries()].map(([k, v]) => `${k}=${v}`).join(' ');
  } catch {
    return 'unavailable';
  }
}

/**
 * Full local-candidate listing for the log. Flags mDNS names and whether at
 * least one *real* (routable) host address was exposed — the single most useful
 * signal when a direct LAN connection refuses to establish.
 */
async function describeLocalCandidates(pc: RTCPeerConnection): Promise<string> {
  try {
    const stats = await pc.getStats();
    const parts: string[] = [];
    let realHosts = 0;
    stats.forEach((report) => {
      const r = report as CandidateStats;
      if (r.type !== 'local-candidate') return;
      const address = candidateAddress(r);
      // An empty address or a ".local" name means the real IP is hidden.
      const hidden = address === '' || address.endsWith('.local');
      if (r.candidateType === 'host' && !hidden) realHosts += 1;
      parts.push(`${r.candidateType ?? '?'}/${r.protocol ?? '?'} ${hidden ? '(hidden)' : address}`);
    });
    if (parts.length === 0) return 'none';
    return `${parts.join(' | ')} — real host candidates: ${realHosts > 0 ? 'YES' : 'no'}`;
  } catch {
    return 'unavailable';
  }
}

/** Which candidate types the successful ICE pair actually used. */
async function selectedCandidatePair(pc: RTCPeerConnection): Promise<string> {
  try {
    const stats = await pc.getStats();
    const byId = new Map<string, CandidateStats>();
    let nominatedId = '';
    stats.forEach((report) => {
      const r = report as CandidateStats;
      byId.set(r.id, r);
      if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) nominatedId = r.id;
    });
    if (!nominatedId) return 'not selected yet';
    const pair = byId.get(nominatedId);
    const local = pair ? byId.get(pair.localCandidateId ?? '') : undefined;
    const remote = pair ? byId.get(pair.remoteCandidateId ?? '') : undefined;
    return `${local?.candidateType ?? '?'}/${local?.protocol ?? '?'} -> ${remote?.candidateType ?? '?'}/${remote?.protocol ?? '?'}`;
  } catch {
    return 'unavailable';
  }
}

/**
 * Watch a DataConnection's ICE state and log candidate gathering. This is the
 * key clue when a connection stalls on "connecting": it shows whether host,
 * server-reflexive (srflx) or relay candidates were actually gathered.
 */
function monitorConnection(role: 'host' | 'client', conn: DataConnection): void {
  const refresh = (): void => {
    const pc = conn.peerConnection;
    if (!pc) return;
    void summarizeCandidates(pc).then((summary) => {
      updateConnectionInfo({
        iceConnection: pc.iceConnectionState,
        iceGathering: pc.iceGatheringState,
        connectionState: 'connectionState' in pc ? pc.connectionState : '-',
        candidates: summary,
      });
    });
  };

  conn.on('iceStateChanged', (state) => {
    const pc = conn.peerConnection;
    updateConnectionInfo({
      iceConnection: state,
      iceGathering: pc ? pc.iceGatheringState : '-',
      connectionState: pc && 'connectionState' in pc ? pc.connectionState : '-',
    });
    diagLog(role, `iceConnectionState=${state}`);
    refresh();
  });

  // Once connected, record which candidate types were actually selected.
  conn.on('open', () => {
    refresh();
    const pc = conn.peerConnection;
    if (!pc) return;
    void Promise.all([summarizeCandidates(pc), selectedCandidatePair(pc), describeLocalCandidates(pc)]).then(
      ([summary, pair, local]) => {
        diagLog(role, `ice connected — selected pair: ${pair} | candidates: ${summary}`);
        diagLog(role, `ice local candidates: ${local}`);
      },
    );
  });

  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
    if (ticks > 20 || !conn.peerConnection) {
      clearInterval(timer);
      return;
    }
    refresh();
    if (ticks % 4 === 0) {
      const pc = conn.peerConnection;
      void Promise.all([summarizeCandidates(pc), describeLocalCandidates(pc)]).then(([summary, local]) => {
        diagLog(role, `ice ${pc.iceConnectionState} gather=${pc.iceGatheringState} cands: ${summary}`);
        diagLog(role, `ice local: ${local}`);
      });
    }
  }, 1500);
}

// ---------------------------------------------------------------------------
// Host (TV side)
// ---------------------------------------------------------------------------

interface HostConnection {
  conn: DataConnection;
  authenticated: boolean;
  name: string;
}

interface IncomingTransfer {
  transferId: string;
  name: string;
  mimeType: string;
  totalSize: number;
  totalChunks: number;
  chunks: (ArrayBuffer | undefined)[];
  received: number;
}

export interface TvPeerHostOptions {
  roomId: string;
  engine: PlayerEngine;
  onRemotesCount?: (count: number) => void;
  onPassphraseSetChange?: (set: boolean) => void;
  onToast?: (level: ToastLevel, message: string) => void;
}

export class TvPeerHost {
  private readonly roomId: string;
  private readonly engine: PlayerEngine;
  private readonly onRemotesCount?: (count: number) => void;
  private readonly onPassphraseSetChange?: (set: boolean) => void;
  private readonly onToast?: (level: ToastLevel, message: string) => void;

  private peer: Peer | null = null;
  private readonly connections = new Map<string, HostConnection>();
  private readonly transfers = new Map<string, IncomingTransfer>();
  private readonly lastAuthFail = new Map<string, number>();

  private storedHash: string | null = null;
  private authLock = false;
  private remotesCountValue = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeSnapshot: (() => void) | null = null;
  private destroyed = false;

  constructor(options: TvPeerHostOptions) {
    this.roomId = options.roomId;
    this.engine = options.engine;
    this.onRemotesCount = options.onRemotesCount;
    this.onPassphraseSetChange = options.onPassphraseSetChange;
    this.onToast = options.onToast;
  }

  get remotesCount(): number {
    return this.remotesCountValue;
  }

  get passphraseSet(): boolean {
    return this.storedHash !== null;
  }

  async start(): Promise<void> {
    if (this.peer || this.destroyed) return;
    this.storedHash = getPassphraseHash();

    updateConnectionInfo({
      role: 'host',
      targetId: '',
      signaling: 'connecting',
      data: 'idle',
      lastError: '',
    });
    diagLog('host', `starting TV host, room=${this.roomId}`);

    const iceServers = await resolveIceServers();
    if (this.destroyed || this.peer) return;
    const turnCount = iceServers.filter((s) => String(s.urls).includes('turn')).length;
    diagLog('host', `ice servers: ${iceServers.length} (turn relays: ${turnCount})`);
    diagLog('host', `local-network assist: ${localNetworkAssistActive() ? 'active' : 'inactive'}`);

    this.peer = new Peer(this.roomId, { config: { iceServers } });
    this.peer.on('open', (id) => {
      this.reconnectAttempt = 0;
      updateConnectionInfo({ signaling: 'open', peerId: id });
      diagLog('host', `signaling open, registered as ${id}`);
    });
    this.peer.on('connection', (conn) => this.handleConnection(conn));
    this.peer.on('disconnected', () => {
      updateConnectionInfo({ signaling: 'disconnected' });
      diagLog('host', 'signaling disconnected');
      this.scheduleReconnect();
    });
    this.peer.on('close', () => {
      updateConnectionInfo({ signaling: 'closed' });
      diagLog('host', 'signaling closed');
    });
    this.peer.on('error', (err) => {
      updateConnectionInfo({ lastError: `${err.type}: ${err.message}` });
      diagLog('host', `peer error ${err.type}: ${err.message}`);
      this.onToast?.('error', `Connection error: ${err.type}`);
      if (err.type === 'network' || err.type === 'socket-error' || err.type === 'socket-closed') {
        this.scheduleReconnect();
      }
    });

    // Push a fresh snapshot on every engine change (incl. time ticks)…
    this.unsubscribeSnapshot = this.engine.snapshot.subscribe(() => this.broadcastStateSync());
    // …plus a steady heartbeat while playing, in case a store update was missed.
    this.syncTimer = setInterval(() => {
      if (this.engine.getSnapshot().isPlaying) this.broadcastStateSync();
    }, STATE_SYNC_INTERVAL_MS);
  }

  stop(): void {
    this.destroyed = true;
    if (this.syncTimer !== null) clearInterval(this.syncTimer);
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.syncTimer = null;
    this.reconnectTimer = null;

    this.unsubscribeSnapshot?.();
    this.unsubscribeSnapshot = null;

    for (const entry of this.connections.values()) {
      try {
        entry.conn.close();
      } catch {
        /* ignore */
      }
    }
    this.connections.clear();
    this.transfers.clear();
    this.lastAuthFail.clear();

    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
    releaseLocalNetworkAssist();
    this.updateRemotesCount();
  }

  /**
   * Ask for a throwaway mic permission so this TV exposes its real LAN IP in ICE
   * host candidates (Chrome hides it behind an mDNS name otherwise). Returns true
   * when active. A TV usually has no mic so this fails harmlessly; the phone
   * exposing its real address is normally enough to bootstrap a direct link.
   */
  async enableLocalAssist(): Promise<boolean> {
    const ok = await acquireLocalNetworkAssist();
    diagLog('host', `local-network assist ${ok ? 'granted (real host candidates)' : 'denied/unavailable'}`);
    return ok;
  }

  /** Clear the stored passphrase and drop every remote so the next one can set up. */
  resetPassphrase(): void {
    setPassphraseHash(null);
    this.storedHash = null;
    this.authLock = false;
    this.onPassphraseSetChange?.(false);

    for (const entry of this.connections.values()) {
      try {
        entry.conn.close();
      } catch {
        /* ignore */
      }
    }
    this.connections.clear();
    this.transfers.clear();
    this.lastAuthFail.clear();
    this.updateRemotesCount();
  }

  /** Send a transient toast to every authenticated remote. */
  broadcastToast(level: ToastLevel, message: string): void {
    this.broadcast({ type: 'TOAST', level, message });
  }

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  private connectionKey(conn: DataConnection): string {
    return conn.connectionId || conn.peer;
  }

  private handleConnection(conn: DataConnection): void {
    const key = this.connectionKey(conn);
    this.connections.set(key, { conn, authenticated: false, name: '' });
    diagLog('host', `incoming data connection from ${conn.peer}`);
    updateConnectionInfo({ data: 'connecting' });
    monitorConnection('host', conn);

    const sendChallenge = (): void => {
      this.sendTo(conn, {
        type: 'AUTH_CHALLENGE',
        mode: this.storedHash ? 'LOGIN_REQUIRED' : 'SETUP_REQUIRED',
      });
    };

    conn.on('data', (data) => this.handleData(conn, data));
    conn.on('close', () => {
      diagLog('host', `data connection closed: ${conn.peer}`);
      this.removeConnection(conn);
    });
    conn.on('error', (err) => {
      diagLog('host', `data connection error: ${err.type}`);
      updateConnectionInfo({ lastError: `data ${err.type}: ${err.message}` });
      this.removeConnection(conn);
    });
    conn.on('open', () => {
      diagLog('host', `data channel open with ${conn.peer}`);
      updateConnectionInfo({ data: 'open' });
      // ICE is done; drop the throwaway mic permission if the host held one.
      releaseLocalNetworkAssist();
      sendChallenge();
    });

    if (conn.open) sendChallenge();
  }

  private removeConnection(conn: DataConnection): void {
    const key = this.connectionKey(conn);
    if (this.connections.delete(key)) {
      this.lastAuthFail.delete(key);
      this.updateRemotesCount();
    }
  }

  private updateRemotesCount(): void {
    let count = 0;
    for (const entry of this.connections.values()) if (entry.authenticated) count += 1;
    this.remotesCountValue = count;
    this.onRemotesCount?.(count);
    this.engine.setRemotesCount(count);
  }

  // -------------------------------------------------------------------------
  // Messaging
  // -------------------------------------------------------------------------

  private sendTo(conn: DataConnection, message: HostMessage): void {
    if (!conn.open) return;
    try {
      conn.send(message);
    } catch {
      /* connection went away — ignore */
    }
  }

  private broadcast(message: HostMessage): void {
    for (const entry of this.connections.values()) {
      if (entry.authenticated) this.sendTo(entry.conn, message);
    }
  }

  private sendStateSyncTo(conn: DataConnection): void {
    this.sendTo(conn, { type: 'STATE_SYNC', snapshot: this.engine.getSnapshot() });
  }

  private broadcastStateSync(): void {
    if (this.destroyed) return;
    let snapshot: PlaybackSnapshot | null = null;
    for (const entry of this.connections.values()) {
      if (!entry.authenticated) continue;
      snapshot = snapshot ?? this.engine.getSnapshot();
      this.sendTo(entry.conn, { type: 'STATE_SYNC', snapshot });
    }
  }

  private handleData(conn: DataConnection, raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const message = raw as RemoteMessage;
    const key = this.connectionKey(conn);
    const entry = this.connections.get(key);
    if (!entry) return;

    if (message.type === 'AUTH_SET') {
      this.handleAuthSet(key, entry, message);
      return;
    }
    if (message.type === 'AUTH_LOGIN') {
      this.handleAuthLogin(key, entry, message);
      return;
    }

    // Everything else requires an authenticated connection.
    if (!entry.authenticated) return;
    this.applyCommand(entry, message);
  }

  // -------------------------------------------------------------------------
  // Authentication
  // -------------------------------------------------------------------------

  private handleAuthSet(key: string, entry: HostConnection, message: RemoteMessage): void {
    if (message.type !== 'AUTH_SET') return;

    // A passphrase already exists — fall back to a normal login attempt.
    if (this.storedHash) {
      this.handleAuthLogin(key, entry, {
        type: 'AUTH_LOGIN',
        passphraseHash: message.passphraseHash,
        nickname: message.nickname,
      });
      return;
    }
    // First AUTH_SET wins; concurrent attempts are told to log in instead.
    if (this.authLock) {
      this.sendTo(entry.conn, { type: 'AUTH_CHALLENGE', mode: 'LOGIN_REQUIRED' });
      return;
    }

    this.authLock = true;
    try {
      if (!message.passphraseHash) return;
      setPassphraseHash(message.passphraseHash);
      this.storedHash = message.passphraseHash;
      entry.authenticated = true;
      entry.name = message.nickname || 'Remote';
      this.onPassphraseSetChange?.(true);

      this.sendTo(entry.conn, { type: 'AUTH_OK', nickname: entry.name });
      this.sendStateSyncTo(entry.conn);
      this.updateRemotesCount();

      for (const [otherKey, other] of this.connections) {
        if (otherKey !== key && !other.authenticated) {
          this.sendTo(other.conn, { type: 'AUTH_CHALLENGE', mode: 'LOGIN_REQUIRED' });
        }
      }
    } finally {
      this.authLock = false;
    }
  }

  private handleAuthLogin(key: string, entry: HostConnection, message: RemoteMessage): void {
    if (message.type !== 'AUTH_LOGIN') return;

    const now = Date.now();
    const lastFail = this.lastAuthFail.get(key) ?? 0;
    if (now - lastFail < AUTH_FAIL_RATE_LIMIT_MS) return; // rate-limited

    if (this.storedHash && message.passphraseHash === this.storedHash) {
      entry.authenticated = true;
      entry.name = message.nickname || 'Remote';
      this.lastAuthFail.delete(key);
      this.sendTo(entry.conn, { type: 'AUTH_OK', nickname: entry.name });
      this.sendStateSyncTo(entry.conn);
      this.updateRemotesCount();
    } else {
      this.lastAuthFail.set(key, now);
      this.sendTo(entry.conn, { type: 'AUTH_FAILED', reason: 'Invalid passphrase' });
    }
  }

  // -------------------------------------------------------------------------
  // Remote commands
  // -------------------------------------------------------------------------

  private applyCommand(entry: HostConnection, message: RemoteMessage): void {
    switch (message.type) {
      case 'CMD_PLAY':
        this.engine.play();
        break;
      case 'CMD_PAUSE':
        this.engine.pause();
        break;
      case 'CMD_NEXT':
        this.engine.next();
        break;
      case 'CMD_PREV':
        this.engine.prev();
        break;
      case 'CMD_SEEK':
        this.engine.seek(message.timeSec);
        break;
      case 'CMD_PLAY_INDEX':
        this.engine.playIndex(message.index);
        break;
      case 'CMD_SET_LOOP':
        this.engine.setLoopMode(message.loopMode);
        break;
      case 'CMD_SET_SHUFFLE':
        this.engine.setShuffle(message.shuffle);
        break;
      case 'QUEUE_ADD': {
        const item = sanitizeQueueItem(message.item);
        if (item) this.engine.addToQueue(item);
        break;
      }
      case 'QUEUE_REMOVE':
        this.engine.removeFromQueue(message.id);
        break;
      case 'QUEUE_REORDER':
        this.engine.reorderQueue(message.fromIndex, message.toIndex);
        break;
      case 'QUEUE_CLEAR':
        this.engine.clearQueue();
        break;
      case 'FILE_TRANSFER_START':
        this.handleTransferStart(entry, message);
        break;
      case 'FILE_TRANSFER_CHUNK':
        this.handleTransferChunk(message);
        break;
      case 'FILE_TRANSFER_END':
        void this.handleTransferEnd(entry, message);
        break;
      default:
        break;
    }
  }

  // -------------------------------------------------------------------------
  // File transfer
  // -------------------------------------------------------------------------

  private handleTransferStart(entry: HostConnection, message: RemoteMessage): void {
    if (message.type !== 'FILE_TRANSFER_START') return;

    if (message.totalSize > MAX_IDB_BYTES) {
      this.sendTo(entry.conn, {
        type: 'FILE_ACK',
        transferId: message.transferId,
        status: 'error',
        message: 'File exceeds the storage limit',
      });
      return;
    }
    if (message.totalChunks <= 0 || message.totalChunks > MAX_TRANSFER_CHUNKS) {
      this.sendTo(entry.conn, {
        type: 'FILE_ACK',
        transferId: message.transferId,
        status: 'error',
        message: 'Invalid transfer size',
      });
      return;
    }

    this.transfers.set(message.transferId, {
      transferId: message.transferId,
      name: message.name,
      mimeType: message.mimeType,
      totalSize: message.totalSize,
      totalChunks: message.totalChunks,
      chunks: new Array<ArrayBuffer | undefined>(message.totalChunks),
      received: 0,
    });
  }

  private handleTransferChunk(message: RemoteMessage): void {
    if (message.type !== 'FILE_TRANSFER_CHUNK') return;
    const transfer = this.transfers.get(message.transferId);
    if (!transfer) return;
    if (message.chunkIndex < 0 || message.chunkIndex >= transfer.totalChunks) return;

    const buffer = toArrayBuffer(message.data);
    if (!buffer) return;

    if (!transfer.chunks[message.chunkIndex]) transfer.received += 1;
    transfer.chunks[message.chunkIndex] = buffer;
  }

  private async handleTransferEnd(entry: HostConnection, message: RemoteMessage): Promise<void> {
    if (message.type !== 'FILE_TRANSFER_END') return;
    const transfer = this.transfers.get(message.transferId);
    if (!transfer) {
      this.sendTo(entry.conn, {
        type: 'FILE_ACK',
        transferId: message.transferId,
        status: 'error',
        message: 'Unknown transfer',
      });
      return;
    }
    this.transfers.delete(message.transferId);

    try {
      const parts: ArrayBuffer[] = [];
      for (let i = 0; i < transfer.totalChunks; i++) {
        const chunk = transfer.chunks[i];
        if (!chunk) throw new Error(`Transfer incomplete (missing chunk ${i})`);
        parts.push(chunk);
      }
      const mimeType = transfer.mimeType || 'audio/mpeg';
      const blob = new Blob(parts, { type: mimeType });
      const trackId = generateId('trk_');

      const keepKeys = this.engine
        .getSnapshot()
        .queue.filter((item) => item.source === 'indexeddb')
        .map((item) => item.urlOrId);
      keepKeys.push(trackId);

      await putAudio(trackId, blob, mimeType);
      await pruneAudio(keepKeys, MAX_IDB_BYTES, MAX_IDB_TRACKS);

      const item: QueueItem = {
        id: generateId('item_'),
        title: transfer.name || 'Uploaded track',
        source: 'indexeddb',
        urlOrId: trackId,
        addedBy: entry.name || 'Remote',
        addedAt: Date.now(),
      };
      this.engine.addToQueue(item);

      this.sendTo(entry.conn, {
        type: 'FILE_ACK',
        transferId: message.transferId,
        status: 'received',
        item,
      });
    } catch (err) {
      const messageText = isQuotaError(err)
        ? 'Not enough storage on the TV'
        : err instanceof Error
          ? err.message
          : 'Upload failed';
      this.sendTo(entry.conn, {
        type: 'FILE_ACK',
        transferId: message.transferId,
        status: 'error',
        message: messageText,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Reconnect
  // -------------------------------------------------------------------------

  private scheduleReconnect(): void {
    if (this.destroyed || this.reconnectTimer !== null) return;
    const delayMs = backoffDelay(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.destroyed) return;
      try {
        this.peer?.reconnect();
      } catch {
        this.scheduleReconnect();
      }
    }, delayMs);
  }
}

// ---------------------------------------------------------------------------
// Client (phone side)
// ---------------------------------------------------------------------------

export interface RemotePeerClientOptions {
  roomId: string;
  nickname: string;
  onMessage: (message: HostMessage) => void;
  onStatusChange: (status: 'connecting' | 'connected' | 'disconnected') => void;
}

function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('File read failed'));
    reader.readAsArrayBuffer(blob);
  });
}

export class RemotePeerClient {
  private readonly roomId: string;
  private readonly nickname: string;
  private readonly onMessage: (message: HostMessage) => void;
  private readonly onStatusChange: (status: 'connecting' | 'connected' | 'disconnected') => void;

  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private active = false;
  private status: 'connecting' | 'connected' | 'disconnected' = 'disconnected';
  private reconnectAttempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingUploads = new Map<string, (item: QueueItem | null) => void>();

  constructor(options: RemotePeerClientOptions) {
    this.roomId = options.roomId;
    this.nickname = options.nickname;
    this.onMessage = options.onMessage;
    this.onStatusChange = options.onStatusChange;
  }

  get connected(): boolean {
    return this.conn !== null && this.conn.open;
  }

  get deviceNickname(): string {
    return this.nickname;
  }

  async connect(): Promise<void> {
    this.active = true;
    if (this.peer) return;
    this.setStatus('connecting');

    updateConnectionInfo({
      role: 'client',
      targetId: this.roomId,
      signaling: 'connecting',
      data: 'idle',
      lastError: '',
    });
    diagLog('client', `starting remote, target room=${this.roomId}`);

    const iceServers = await resolveIceServers();
    if (!this.active) return;
    const turnCount = iceServers.filter((s) => String(s.urls).includes('turn')).length;
    diagLog('client', `ice servers: ${iceServers.length} (turn relays: ${turnCount})`);

    // Best effort: expose real LAN IPs so the phone and TV can meet directly.
    // On Safari this only works from a user gesture, so failure is non-fatal.
    await this.acquireAssist();
    if (!this.active) return;

    try {
      this.peer = new Peer({ config: { iceServers } });
    } catch (err) {
      diagLog('client', `failed to create Peer: ${err instanceof Error ? err.message : String(err)}`);
      this.scheduleRetry();
      return;
    }

    this.peer.on('open', (id) => {
      this.reconnectAttempt = 0;
      updateConnectionInfo({ signaling: 'open', peerId: id });
      diagLog('client', `signaling open, my peer id=${id}`);
      this.openDataConnection();
    });
    this.peer.on('disconnected', () => {
      updateConnectionInfo({ signaling: 'disconnected' });
      diagLog('client', 'signaling disconnected');
      this.setStatus('disconnected');
      this.scheduleRetry();
    });
    this.peer.on('error', (err) => {
      updateConnectionInfo({ signaling: 'error', lastError: `${err.type}: ${err.message}` });
      diagLog('client', `peer error ${err.type}: ${err.message}`);
      this.setStatus('disconnected');
      this.scheduleRetry();
    });
    this.peer.on('close', () => {
      updateConnectionInfo({ signaling: 'closed' });
      diagLog('client', 'signaling closed');
      this.setStatus('disconnected');
    });
  }

  disconnect(): void {
    this.active = false;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;

    diagLog('client', 'disconnect() called');
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    this.conn = null;

    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
    releaseLocalNetworkAssist();
    updateConnectionInfo({ signaling: 'closed', data: 'idle' });
    this.setStatus('disconnected');
  }

  send(message: RemoteMessage): void {
    if (!this.conn || !this.conn.open) return;
    try {
      this.conn.send(message);
    } catch {
      /* ignore */
    }
  }

  /** Chunk a file over the data channel and resolve with the queued item (or null). */
  async uploadFile(
    file: File,
    onProgress?: (sent: number, total: number) => void,
  ): Promise<QueueItem | null> {
    const conn = this.conn;
    if (!conn || !conn.open) return null;

    const transferId = generateId('tx_');
    const totalChunks = Math.max(1, Math.ceil(file.size / FILE_CHUNK_SIZE));

    const ackPromise = new Promise<QueueItem | null>((resolve) => {
      this.pendingUploads.set(transferId, resolve);
    });
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<QueueItem | null>((resolve) => {
      timeoutTimer = setTimeout(() => resolve(null), UPLOAD_ACK_TIMEOUT_MS);
    });

    try {
      conn.send({
        type: 'FILE_TRANSFER_START',
        transferId,
        name: file.name,
        mimeType: file.type || 'audio/mpeg',
        totalSize: file.size,
        totalChunks,
      });

      let sent = 0;
      for (let index = 0; index < totalChunks; index++) {
        const start = index * FILE_CHUNK_SIZE;
        const end = Math.min(start + FILE_CHUNK_SIZE, file.size);
        const buffer = await blobToArrayBuffer(file.slice(start, end));
        conn.send({ type: 'FILE_TRANSFER_CHUNK', transferId, chunkIndex: index, data: buffer });
        sent = end;
        onProgress?.(sent, file.size);
        await this.drain(conn);
      }

      conn.send({ type: 'FILE_TRANSFER_END', transferId });

      const result = await Promise.race([ackPromise, timeoutPromise]);
      return result;
    } catch {
      return null;
    } finally {
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      this.pendingUploads.delete(transferId);
    }
  }

  /** Resolve a pending upload when the host acknowledges it. */
  private resolveUpload(message: HostMessage): void {
    if (message.type !== 'FILE_ACK') return;
    const resolve = this.pendingUploads.get(message.transferId);
    if (!resolve) return;
    this.pendingUploads.delete(message.transferId);
    resolve(message.status === 'received' ? message.item ?? null : null);
  }

  /**
   * Acquire the local-network assist (throwaway mic permission) with a timeout
   * so a slow/ignored permission prompt never blocks the connection attempt.
   */
  private async acquireAssist(): Promise<void> {
    if (localNetworkAssistActive()) return;
    const granted = await Promise.race([
      acquireLocalNetworkAssist(),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(localNetworkAssistActive()), ASSIST_TIMEOUT_MS)),
    ]);
    diagLog(
      'client',
      `local-network assist ${granted ? 'active (real host candidates)' : 'inactive (mDNS candidates only)'}`,
    );
  }

  private openDataConnection(): void {
    if (!this.active || !this.peer) return;

    diagLog('client', `dialing TV ${this.roomId}…`);
    updateConnectionInfo({ data: 'connecting' });
    const conn = this.peer.connect(this.roomId, { reliable: true });
    this.conn = conn;
    monitorConnection('client', conn);

    conn.on('open', () => {
      this.reconnectAttempt = 0;
      updateConnectionInfo({ data: 'open' });
      diagLog('client', 'data channel open — connected to TV');
      this.setStatus('connected');
      // ICE is done; drop the throwaway mic permission.
      releaseLocalNetworkAssist();
    });
    conn.on('data', (data) => {
      if (!data || typeof data !== 'object') return;
      const message = data as HostMessage;
      if (message.type === 'FILE_ACK') this.resolveUpload(message);
      this.onMessage(message);
    });
    conn.on('close', () => {
      diagLog('client', 'data connection closed');
      updateConnectionInfo({ data: 'closed' });
      if (this.conn === conn) this.conn = null;
      this.setStatus('disconnected');
      this.scheduleRetry();
    });
    conn.on('error', (err) => {
      diagLog('client', `data connection error ${err.type}: ${err.message}`);
      updateConnectionInfo({ data: 'error', lastError: `data ${err.type}: ${err.message}` });
      if (this.conn === conn) this.conn = null;
      this.setStatus('disconnected');
      this.scheduleRetry();
    });
  }

  private scheduleRetry(): void {
    if (!this.active || this.retryTimer !== null) return;
    const delayMs = backoffDelay(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.active) return;
      this.teardownPeer();
      void this.connect();
    }, delayMs);
  }

  private teardownPeer(): void {
    diagLog('client', 'tearing down peer before retry');
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    this.conn = null;
    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
    releaseLocalNetworkAssist();
    updateConnectionInfo({ signaling: 'closed', data: 'idle' });
  }

  private setStatus(status: 'connecting' | 'connected' | 'disconnected'): void {
    if (this.status === status) return;
    this.status = status;
    this.onStatusChange(status);
  }

  /** Avoid overflowing the DataChannel buffer on older browsers. */
  private async drain(conn: DataConnection): Promise<void> {
    const channel = conn.dataChannel;
    const maxBuffered = 256 * 1024;
    let guard = 0;
    while (channel && channel.bufferedAmount > maxBuffered && guard < 500) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      guard += 1;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
