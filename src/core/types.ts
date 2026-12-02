// Shared data models and the WebRTC message protocol.
// This file is the single source of truth for cross-module contracts.

export type TrackSource = 'builtin' | 'indexeddb' | 'youtube_video' | 'youtube_playlist';

export interface QueueItem {
  /** Unique item ID in queue. */
  id: string;
  /** Display title (filename, metadata, or YT ID/label). */
  title: string;
  source: TrackSource;
  /** Relative path ('audio/x.mp3'), IndexedDB key, or YT video/playlist ID. */
  urlOrId: string;
  /** Optional duration in seconds. */
  durationSec?: number;
  /** Remote nickname that added the item. */
  addedBy?: string;
  addedAt: number;
}

export type LoopMode = 'none' | 'queue' | 'one';

export interface PersistedQueueState {
  queue: QueueItem[];
  currentIndex: number;
  currentTimeSec: number;
  loopMode: LoopMode;
  shuffle: boolean;
}

export interface PlaybackSnapshot {
  isPlaying: boolean;
  /** True after the user clicks/presses OK once on the TV. */
  audioUnlocked: boolean;
  currentItem: QueueItem | null;
  currentIndex: number;
  currentTimeSec: number;
  durationSec: number;
  queue: QueueItem[];
  loopMode: LoopMode;
  shuffle: boolean;
  connectedRemotesCount: number;
  isYoutubeActive: boolean;
}

export type AuthMode = 'SETUP_REQUIRED' | 'LOGIN_REQUIRED';
export type ToastLevel = 'info' | 'warn' | 'error';
export type FileTransferStatus = 'received' | 'error';

export type HostMessage =
  | { type: 'AUTH_CHALLENGE'; mode: AuthMode }
  | { type: 'AUTH_OK'; nickname?: string }
  | { type: 'AUTH_FAILED'; reason: string }
  | { type: 'STATE_SYNC'; snapshot: PlaybackSnapshot }
  | {
      type: 'FILE_ACK';
      transferId: string;
      status: FileTransferStatus;
      message?: string;
      item?: QueueItem;
    }
  | { type: 'TOAST'; level: ToastLevel; message: string };

export type RemoteMessage =
  | { type: 'AUTH_SET'; passphraseHash: string; nickname: string }
  | { type: 'AUTH_LOGIN'; passphraseHash: string; nickname: string }
  | { type: 'CMD_PLAY' }
  | { type: 'CMD_PAUSE' }
  | { type: 'CMD_NEXT' }
  | { type: 'CMD_PREV' }
  | { type: 'CMD_SEEK'; timeSec: number }
  | { type: 'CMD_PLAY_INDEX'; index: number }
  | { type: 'CMD_SET_LOOP'; loopMode: LoopMode }
  | { type: 'CMD_SET_SHUFFLE'; shuffle: boolean }
  | { type: 'QUEUE_ADD'; item: QueueItem }
  | { type: 'QUEUE_REMOVE'; id: string }
  | { type: 'QUEUE_REORDER'; fromIndex: number; toIndex: number }
  | { type: 'QUEUE_CLEAR' }
  | {
      type: 'FILE_TRANSFER_START';
      transferId: string;
      name: string;
      mimeType: string;
      totalSize: number;
      totalChunks: number;
    }
  | {
      type: 'FILE_TRANSFER_CHUNK';
      transferId: string;
      chunkIndex: number;
      data: ArrayBuffer;
    }
  | { type: 'FILE_TRANSFER_END'; transferId: string };

export type PeerMessage = HostMessage | RemoteMessage;
