// Unified playback engine: one reused <audio> element for builtin/IndexedDB
// tracks plus a lazily-created YouTube IFrame player, wrapped behind a single
// Svelte store-backed API.

import { get, writable } from 'svelte/store';
import type { Readable } from 'svelte/store';
import { BUILTIN_TRACKS } from '../config/defaults';
import {
  flushQueueTime,
  generateId,
  getAudio,
  hasAudio,
  loadQueueState,
  saveQueueState,
  saveQueueTime,
} from './storage';
import type { LoopMode, PlaybackSnapshot, QueueItem, ToastLevel } from './types';

// ---------------------------------------------------------------------------
// Minimal YouTube IFrame API typings (the global is untyped at runtime).
// ---------------------------------------------------------------------------

interface YTPlayerOptions {
  playerVars?: Record<string, number | string>;
  events?: {
    onReady?: () => void;
    onStateChange?: (event: { data: number }) => void;
    onError?: (event: { data: number }) => void;
  };
}

interface YTPlayer {
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
  cueVideoById(options: { videoId: string; startSeconds?: number }): void;
  loadPlaylist(options: {
    list: string;
    listType: 'playlist';
    index?: number;
    startSeconds?: number;
  }): void;
  cuePlaylist(options: {
    list: string;
    listType: 'playlist';
    index?: number;
    startSeconds?: number;
  }): void;
  playVideo(): void;
  pauseVideo(): void;
  stopVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

interface YTNamespace {
  Player: new (element: HTMLElement, options: YTPlayerOptions) => YTPlayer;
  PlayerState: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

type YTWindow = Window & {
  YT?: YTNamespace;
  onYouTubeIframeAPIReady?: () => void;
};

const YT_API_URL = 'https://www.youtube.com/iframe_api';

function getYT(): YTNamespace | undefined {
  return typeof window === 'undefined' ? undefined : (window as YTWindow).YT;
}

function builtinQueueItems(): QueueItem[] {
  const now = Date.now();
  return BUILTIN_TRACKS.map((track) => ({
    id: generateId('bi_'),
    title: track.title,
    source: 'builtin' as const,
    urlOrId: track.file,
    addedBy: 'builtin',
    addedAt: now,
  }));
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  if (index < 0) return 0;
  if (index >= length) return length - 1;
  return index;
}

export class PlayerEngine {
  /** Reactive snapshot consumed by the UI. */
  readonly snapshot: Readable<PlaybackSnapshot>;

  private readonly audio: HTMLAudioElement;
  private readonly store = writable<PlaybackSnapshot>({
    isPlaying: false,
    audioUnlocked: false,
    currentItem: null,
    currentIndex: -1,
    currentTimeSec: 0,
    durationSec: 0,
    queue: [],
    loopMode: 'none',
    shuffle: false,
    connectedRemotesCount: 0,
    isYoutubeActive: false,
  });

  private queue: QueueItem[] = [];
  private currentIndex = -1;
  private loopMode: LoopMode = 'none';
  private shuffle = false;
  private isPlaying = false;
  private audioUnlocked = false;
  private isYoutubeActive = false;
  private connectedRemotesCount = 0;
  private currentTimeSec = 0;
  private durationSec = 0;

  private toastHandler: ((level: ToastLevel, message: string) => void) | null = null;

  // Object URL for the active IndexedDB track (revoked as soon as we leave it).
  private currentObjectUrl: string | null = null;

  // YouTube state.
  private ytContainer: HTMLElement | null = null;
  private ytPlayer: YTPlayer | null = null;
  private ytPlayerPromise: Promise<YTPlayer> | null = null;
  private ytApiPromise: Promise<void> | null = null;
  private ytSkipTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingYtActivation: { item: QueueItem; autoPlay: boolean; startSeconds: number } | null =
    null;

  // Timers / listeners.
  private timeTicker: ReturnType<typeof setInterval> | null = null;
  private keepaliveVideo: HTMLVideoElement | null = null;
  private wakeLockSentinel: WakeLockSentinel | null = null;
  private destroyed = false;
  private initialized = false;

  private readonly onEnded = (): void => this.advanceAfterEnd();
  private readonly onPlay = (): void => {
    this.isPlaying = true;
    this.emit();
  };
  private readonly onPause = (): void => {
    this.isPlaying = false;
    this.emit();
  };
  private readonly onDurationChange = (): void => {
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0) {
      this.durationSec = d;
      this.emit();
    }
  };
  private readonly onAudioError = (): void => {
    if (this.isYoutubeActive || this.destroyed) return;
    this.toast('warn', 'Could not play this track; skipping…');
    this.scheduleSkip();
  };
  private readonly onBeforeUnload = (): void => flushQueueTime();
  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') flushQueueTime();
  };

  constructor(audioElement: HTMLAudioElement) {
    this.audio = audioElement;
    this.snapshot = this.store;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  getSnapshot(): PlaybackSnapshot {
    return get(this.store);
  }

  setToastHandler(cb: (level: ToastLevel, message: string) => void): void {
    this.toastHandler = cb;
  }

  /** Restore persisted state (without autoplaying) and prepare the current item. */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const persisted = loadQueueState();
    if (persisted && Array.isArray(persisted.queue) && persisted.queue.length > 0) {
      this.queue = persisted.queue;
      this.currentIndex = clampIndex(persisted.currentIndex, this.queue.length);
      this.currentTimeSec = Number.isFinite(persisted.currentTimeSec) ? persisted.currentTimeSec : 0;
      this.loopMode = persisted.loopMode ?? 'none';
      this.shuffle = Boolean(persisted.shuffle);
      await this.dropMissingIndexedDbItems();
    } else {
      this.queue = builtinQueueItems();
      this.currentIndex = 0;
    }

    this.attachAudioListeners();
    this.startTimeTicker();
    window.addEventListener('beforeunload', this.onBeforeUnload);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.loadCurrent(false, this.currentTimeSec);
    this.persistQueue();
    this.emit();
  }

  /** Called after the first user gesture on the TV. */
  async unlockAudio(): Promise<void> {
    if (this.destroyed) return;

    if (!this.audioUnlocked) {
      this.audioUnlocked = true;
      this.emit();

      await this.requestFullscreenSafe();
      await this.requestWakeLock();
      this.startKeepalive();
    }

    if (this.queue.length === 0) {
      this.queue = builtinQueueItems();
      this.currentIndex = 0;
    }
    if (this.currentIndex < 0 || this.currentIndex >= this.queue.length) {
      this.currentIndex = 0;
    }

    const startSeconds = this.currentTimeSec;
    this.loadCurrent(true, startSeconds);
    this.emit();
  }

  play(): void {
    if (this.destroyed) return;
    if (this.queue.length === 0) {
      this.queue = builtinQueueItems();
      this.currentIndex = 0;
      this.loadCurrent(this.audioUnlocked);
      return;
    }
    if (this.isYoutubeActive) {
      this.ytPlayer?.playVideo();
    } else {
      this.tryPlayAudio();
    }
  }

  pause(): void {
    if (this.isYoutubeActive) {
      this.ytPlayer?.pauseVideo();
    } else {
      try {
        this.audio.pause();
      } catch {
        /* ignore */
      }
    }
    this.isPlaying = false;
    this.emit();
  }

  toggle(): void {
    if (this.isPlaying) this.pause();
    else this.play();
  }

  seek(sec: number): void {
    const target = Math.max(0, sec);
    this.currentTimeSec = target;
    if (this.isYoutubeActive && this.ytPlayer) {
      this.ytPlayer.seekTo(target, true);
    } else {
      try {
        this.audio.currentTime = target;
      } catch {
        /* not seekable yet */
      }
    }
    this.emit();
  }

  next(): void {
    if (this.queue.length === 0) {
      this.handleQueueExhausted();
      return;
    }
    if (this.shuffle && this.queue.length > 1) {
      this.playIndex(this.randomOtherIndex());
      return;
    }
    this.playIndex((this.currentIndex + 1) % this.queue.length);
  }

  prev(): void {
    if (this.queue.length === 0) return;
    this.playIndex((this.currentIndex - 1 + this.queue.length) % this.queue.length);
  }

  playIndex(index: number): void {
    if (index < 0 || index >= this.queue.length) return;
    this.currentIndex = index;
    this.currentTimeSec = 0;
    this.durationSec = 0;
    this.persistQueue();
    this.loadCurrent(this.audioUnlocked);
  }

  setLoopMode(mode: LoopMode): void {
    if (this.loopMode === mode) return;
    this.loopMode = mode;
    this.persistQueue();
    this.emit();
  }

  setShuffle(enabled: boolean): void {
    if (this.shuffle === enabled) return;
    this.shuffle = enabled;
    this.persistQueue();
    this.emit();
  }

  addToQueue(item: QueueItem): void {
    const wasEmpty = this.queue.length === 0;
    this.queue.push(item);
    if (wasEmpty) this.currentIndex = 0;
    this.persistQueue();
    this.emit();
    if (wasEmpty) this.loadCurrent(this.audioUnlocked);
  }

  removeFromQueue(id: string): void {
    const index = this.queue.findIndex((item) => item.id === id);
    if (index < 0) return;

    const wasCurrent = index === this.currentIndex;
    this.queue.splice(index, 1);

    if (this.queue.length === 0) {
      this.queue = builtinQueueItems();
      this.currentIndex = 0;
      this.persistQueue();
      this.loadCurrent(this.audioUnlocked);
      return;
    }

    if (wasCurrent) {
      this.currentIndex = Math.min(index, this.queue.length - 1);
      this.currentTimeSec = 0;
      this.persistQueue();
      this.loadCurrent(this.audioUnlocked);
      return;
    }

    if (index < this.currentIndex) this.currentIndex -= 1;
    this.persistQueue();
    this.emit();
  }

  reorderQueue(fromIndex: number, toIndex: number): void {
    const length = this.queue.length;
    if (
      fromIndex < 0 ||
      fromIndex >= length ||
      toIndex < 0 ||
      toIndex >= length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const currentId = this.queue[this.currentIndex]?.id;
    const [moved] = this.queue.splice(fromIndex, 1);
    this.queue.splice(toIndex, 0, moved);

    if (currentId) {
      const newIndex = this.queue.findIndex((item) => item.id === currentId);
      if (newIndex >= 0) this.currentIndex = newIndex;
    }

    this.persistQueue();
    this.emit();
  }

  /** Reset the queue back to the built-in fallback playlist. */
  clearQueue(): void {
    this.queue = builtinQueueItems();
    this.currentIndex = 0;
    this.currentTimeSec = 0;
    this.durationSec = 0;
    this.persistQueue();
    this.loadCurrent(this.audioUnlocked);
    this.emit();
  }

  setRemotesCount(count: number): void {
    if (this.connectedRemotesCount === count) return;
    this.connectedRemotesCount = count;
    this.emit();
  }

  /** Register the container element the YouTube iframe should live in. */
  attachYouTubeContainer(element: HTMLElement): void {
    if (this.ytContainer === element) return;

    // A different container means the widget remounted; rebuild the player.
    this.destroyYtPlayer();
    this.ytContainer = element;

    const pending = this.pendingYtActivation;
    if (pending && this.isYoutubeActive) {
      this.pendingYtActivation = null;
      void this.activateYouTube(pending.item, pending.autoPlay, pending.startSeconds);
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.timeTicker !== null) clearInterval(this.timeTicker);
    if (this.ytSkipTimer !== null) clearTimeout(this.ytSkipTimer);
    this.timeTicker = null;
    this.ytSkipTimer = null;

    window.removeEventListener('beforeunload', this.onBeforeUnload);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.detachAudioListeners();

    flushQueueTime();
    this.stopAudio();
    this.destroyYtPlayer();

    if (this.keepaliveVideo) {
      try {
        this.keepaliveVideo.pause();
        this.keepaliveVideo.remove();
      } catch {
        /* ignore */
      }
      this.keepaliveVideo = null;
    }
    if (this.wakeLockSentinel) {
      void this.wakeLockSentinel.release().catch(() => undefined);
      this.wakeLockSentinel = null;
    }
  }

  // -------------------------------------------------------------------------
  // Backend loading
  // -------------------------------------------------------------------------

  private loadCurrent(autoPlay: boolean, startSeconds = 0): void {
    const item = this.queue[this.currentIndex];
    if (!item) {
      this.handleQueueExhausted();
      return;
    }
    if (item.source === 'youtube_video' || item.source === 'youtube_playlist') {
      void this.activateYouTube(item, autoPlay, startSeconds);
    } else {
      void this.activateAudio(item, autoPlay, startSeconds);
    }
  }

  private async activateAudio(
    item: QueueItem,
    autoPlay: boolean,
    startSeconds: number,
  ): Promise<void> {
    this.teardownYoutube();

    let src: string;
    if (item.source === 'indexeddb') {
      let record: Awaited<ReturnType<typeof getAudio>>;
      try {
        record = await getAudio(item.urlOrId);
      } catch {
        record = undefined;
      }
      if (this.destroyed || this.queue[this.currentIndex]?.id !== item.id) return;
      if (!record) {
        this.toast('warn', `Missing audio for “${item.title}”; skipping.`);
        this.skipMissingItem(item);
        return;
      }
      this.revokeObjectUrl();
      this.currentObjectUrl = URL.createObjectURL(record.blob);
      src = this.currentObjectUrl;
    } else {
      this.revokeObjectUrl();
      src = new URL(item.urlOrId, document.baseURI).href;
    }

    // The active item may have changed while we awaited the blob.
    if (this.destroyed || this.queue[this.currentIndex]?.id !== item.id) return;

    const audio = this.audio;
    if (audio.getAttribute('src') !== src) {
      audio.src = src;
      try {
        audio.load();
      } catch {
        /* ignore */
      }
    }
    if (startSeconds > 0) {
      try {
        audio.currentTime = startSeconds;
      } catch {
        /* not seekable yet */
      }
    }

    this.emit();
    if (autoPlay) this.tryPlayAudio();
  }

  private async activateYouTube(
    item: QueueItem,
    autoPlay: boolean,
    startSeconds: number,
  ): Promise<void> {
    this.isYoutubeActive = true;
    this.stopAudio();
    this.emit();

    if (!this.ytContainer) {
      // The corner widget has not mounted yet; retry once it attaches.
      this.pendingYtActivation = { item, autoPlay, startSeconds };
      return;
    }

    let player: YTPlayer;
    try {
      player = await this.ensureYtPlayer();
    } catch {
      if (!this.destroyed) this.toast('error', 'Could not load the YouTube player.');
      return;
    }
    if (this.destroyed || this.queue[this.currentIndex]?.id !== item.id) return;

    if (item.source === 'youtube_playlist') {
      const options = {
        list: item.urlOrId,
        listType: 'playlist' as const,
        index: 0,
        startSeconds,
      };
      if (autoPlay) player.loadPlaylist(options);
      else player.cuePlaylist(options);
    } else {
      const options = { videoId: item.urlOrId, startSeconds };
      if (autoPlay) player.loadVideoById(options);
      else player.cueVideoById(options);
    }
    this.emit();
  }

  // -------------------------------------------------------------------------
  // Queue / end-of-track logic
  // -------------------------------------------------------------------------

  private advanceAfterEnd(): void {
    if (this.queue.length === 0) {
      this.handleQueueExhausted();
      return;
    }
    if (this.loopMode === 'one') {
      this.restartCurrent();
      return;
    }
    if (this.loopMode === 'queue') {
      const nextIndex =
        this.shuffle && this.queue.length > 1
          ? this.randomOtherIndex()
          : (this.currentIndex + 1) % this.queue.length;
      this.playIndex(nextIndex);
      return;
    }
    // loopMode === 'none'
    if (this.currentIndex < this.queue.length - 1) {
      const nextIndex =
        this.shuffle && this.queue.length > 1 ? this.randomOtherIndex() : this.currentIndex + 1;
      this.playIndex(nextIndex);
    } else {
      this.handleQueueExhausted();
    }
  }

  private restartCurrent(): void {
    if (!this.queue[this.currentIndex]) return;
    this.currentTimeSec = 0;
    if (this.isYoutubeActive && this.ytPlayer) {
      this.ytPlayer.seekTo(0, true);
      this.ytPlayer.playVideo();
    } else {
      try {
        this.audio.currentTime = 0;
      } catch {
        /* ignore */
      }
      this.tryPlayAudio();
    }
    this.emit();
  }

  /**
   * loopMode 'none' at the end of the queue: fall back to the built-in playlist
   * so playback never stalls on silence. Built-ins are appended once and then
   * looped in place (no unbounded queue growth).
   */
  private handleQueueExhausted(): void {
    let firstBuiltin = this.queue.findIndex((item) => item.source === 'builtin');
    if (firstBuiltin === -1) {
      this.queue = this.queue.concat(builtinQueueItems());
      firstBuiltin = this.queue.findIndex((item) => item.source === 'builtin');
    }
    if (firstBuiltin === -1) {
      this.currentIndex = -1;
      this.persistQueue();
      this.emit();
      return;
    }
    this.playIndex(firstBuiltin);
  }

  private skipMissingItem(item: QueueItem): void {
    const index = this.queue.findIndex((entry) => entry.id === item.id);
    if (index >= 0) {
      this.queue.splice(index, 1);
      if (this.currentIndex > index) this.currentIndex -= 1;
      if (this.currentIndex >= this.queue.length) this.currentIndex = 0;
    }
    if (this.queue.length === 0) {
      this.queue = builtinQueueItems();
      this.currentIndex = 0;
    }
    this.persistQueue();
    this.loadCurrent(this.audioUnlocked);
  }

  private randomOtherIndex(): number {
    if (this.queue.length <= 1) return 0;
    let index = this.currentIndex;
    let guard = 0;
    while (index === this.currentIndex && guard < 20) {
      index = Math.floor(Math.random() * this.queue.length);
      guard += 1;
    }
    return index;
  }

  private scheduleSkip(): void {
    if (this.ytSkipTimer !== null) clearTimeout(this.ytSkipTimer);
    this.ytSkipTimer = setTimeout(() => {
      this.ytSkipTimer = null;
      if (!this.destroyed) this.next();
    }, 2000);
  }

  // -------------------------------------------------------------------------
  // YouTube player plumbing
  // -------------------------------------------------------------------------

  private loadYoutubeApi(): Promise<void> {
    if (getYT()?.Player) return Promise.resolve();
    if (this.ytApiPromise) return this.ytApiPromise;

    this.ytApiPromise = new Promise<void>((resolve, reject) => {
      const win = window as YTWindow;
      const previous = win.onYouTubeIframeAPIReady;
      win.onYouTubeIframeAPIReady = () => {
        if (typeof previous === 'function') previous();
        resolve();
      };
      const script = document.createElement('script');
      script.src = YT_API_URL;
      script.async = true;
      script.onerror = () => reject(new Error('Failed to load the YouTube IFrame API'));
      document.head.appendChild(script);
    });
    return this.ytApiPromise;
  }

  private ensureYtPlayer(): Promise<YTPlayer> {
    if (this.ytPlayer) return Promise.resolve(this.ytPlayer);
    if (this.ytPlayerPromise) return this.ytPlayerPromise;
    if (!this.ytContainer) return Promise.reject(new Error('No YouTube container attached'));

    this.ytPlayerPromise = this.loadYoutubeApi()
      .then(
        () =>
          new Promise<YTPlayer>((resolve, reject) => {
            const ns = getYT();
            const container = this.ytContainer;
            if (!ns || !container) {
              reject(new Error('YouTube IFrame API unavailable'));
              return;
            }
            const playerVars: Record<string, number | string> = {
              autoplay: 0,
              controls: 0,
              playsinline: 1,
              rel: 0,
              modestbranding: 1,
              enablejsapi: 1,
            };
            if (typeof location !== 'undefined' && location.protocol.startsWith('http')) {
              playerVars.origin = location.origin;
            }
            const player = new ns.Player(container, {
              playerVars,
              events: {
                onReady: () => {
                  this.ytPlayer = player;
                  resolve(player);
                },
                onStateChange: (event) => this.handleYtStateChange(event.data),
                onError: (event) => this.handleYtError(event.data),
              },
            });
          }),
      )
      .catch((err: unknown) => {
        // Don't cache a failure — allow a later retry.
        this.ytPlayerPromise = null;
        this.ytApiPromise = null;
        throw err;
      });

    return this.ytPlayerPromise;
  }

  private handleYtStateChange(state: number): void {
    if (this.destroyed || !this.isYoutubeActive) return;
    const ns = getYT();
    if (!ns) return;

    if (state === ns.PlayerState.PLAYING) {
      this.isPlaying = true;
      this.emit();
    } else if (state === ns.PlayerState.PAUSED) {
      this.isPlaying = false;
      this.emit();
    } else if (state === ns.PlayerState.ENDED) {
      this.isPlaying = false;
      this.emit();
      this.advanceAfterEnd();
    }
  }

  private handleYtError(code: number): void {
    if (this.destroyed || !this.isYoutubeActive) return;
    this.toast('warn', `YouTube error ${code}; skipping…`);
    this.scheduleSkip();
  }

  private teardownYoutube(): void {
    this.pendingYtActivation = null;
    if (!this.isYoutubeActive && !this.ytPlayer) return;
    this.isYoutubeActive = false;
    if (this.ytPlayer) {
      try {
        this.ytPlayer.stopVideo();
      } catch {
        /* ignore */
      }
    }
  }

  private destroyYtPlayer(): void {
    if (this.ytPlayer) {
      try {
        this.ytPlayer.destroy();
      } catch {
        /* ignore */
      }
      this.ytPlayer = null;
    }
    this.ytPlayerPromise = null;
  }

  // -------------------------------------------------------------------------
  // Audio element helpers
  // -------------------------------------------------------------------------

  private stopAudio(): void {
    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      /* ignore */
    }
    this.revokeObjectUrl();
  }

  private tryPlayAudio(): void {
    try {
      const result = this.audio.play();
      if (result && typeof result.catch === 'function') result.catch(() => undefined);
    } catch {
      /* autoplay blocked */
    }
  }

  private revokeObjectUrl(): void {
    if (this.currentObjectUrl) {
      try {
        URL.revokeObjectURL(this.currentObjectUrl);
      } catch {
        /* ignore */
      }
      this.currentObjectUrl = null;
    }
  }

  private attachAudioListeners(): void {
    this.audio.addEventListener('ended', this.onEnded);
    this.audio.addEventListener('play', this.onPlay);
    this.audio.addEventListener('pause', this.onPause);
    this.audio.addEventListener('durationchange', this.onDurationChange);
    this.audio.addEventListener('error', this.onAudioError);
  }

  private detachAudioListeners(): void {
    this.audio.removeEventListener('ended', this.onEnded);
    this.audio.removeEventListener('play', this.onPlay);
    this.audio.removeEventListener('pause', this.onPause);
    this.audio.removeEventListener('durationchange', this.onDurationChange);
    this.audio.removeEventListener('error', this.onAudioError);
  }

  // -------------------------------------------------------------------------
  // Time tracking & persistence
  // -------------------------------------------------------------------------

  private startTimeTicker(): void {
    if (this.timeTicker !== null) return;
    this.timeTicker = setInterval(() => {
      if (!this.isPlaying || this.destroyed) return;
      const time = this.getBackendTime();
      const duration = this.getBackendDuration();
      const changed =
        Math.abs(time - this.currentTimeSec) >= 0.25 ||
        Math.abs(duration - this.durationSec) >= 0.25;
      this.currentTimeSec = time;
      if (duration > 0) this.durationSec = duration;
      if (changed) {
        this.emit();
        saveQueueTime(time);
      }
    }, 1000);
  }

  private getBackendTime(): number {
    if (this.isYoutubeActive && this.ytPlayer) {
      try {
        return this.ytPlayer.getCurrentTime() || 0;
      } catch {
        return this.currentTimeSec;
      }
    }
    const time = this.audio.currentTime;
    return Number.isFinite(time) ? time : this.currentTimeSec;
  }

  private getBackendDuration(): number {
    if (this.isYoutubeActive && this.ytPlayer) {
      try {
        return this.ytPlayer.getDuration() || 0;
      } catch {
        return this.durationSec;
      }
    }
    const duration = this.audio.duration;
    return Number.isFinite(duration) && duration > 0 ? duration : this.durationSec;
  }

  private persistQueue(): void {
    saveQueueState({
      queue: this.queue,
      currentIndex: this.currentIndex,
      currentTimeSec: this.currentTimeSec,
      loopMode: this.loopMode,
      shuffle: this.shuffle,
    });
  }

  private async dropMissingIndexedDbItems(): Promise<void> {
    const kept: QueueItem[] = [];
    const targetId = this.queue[this.currentIndex]?.id ?? null;
    let newIndex = -1;

    for (const item of this.queue) {
      if (item.source === 'indexeddb') {
        let exists = false;
        try {
          exists = await hasAudio(item.urlOrId);
        } catch {
          // IndexedDB unavailable — treat as missing so we don't crash.
          exists = false;
        }
        if (!exists) continue;
      }
      if (item.id === targetId) newIndex = kept.length;
      kept.push(item);
    }

    if (kept.length === 0) {
      this.queue = builtinQueueItems();
      this.currentIndex = 0;
      return;
    }
    this.queue = kept;
    this.currentIndex = newIndex >= 0 ? newIndex : clampIndex(this.currentIndex, kept.length);
  }

  // -------------------------------------------------------------------------
  // Browser API guards
  // -------------------------------------------------------------------------

  private async requestFullscreenSafe(): Promise<void> {
    try {
      const element = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => void;
      };
      if (typeof element.requestFullscreen === 'function') {
        await element.requestFullscreen();
      } else if (typeof element.webkitRequestFullscreen === 'function') {
        element.webkitRequestFullscreen();
      }
    } catch {
      /* unsupported or denied — ignore */
    }
  }

  private async requestWakeLock(): Promise<void> {
    try {
      const nav = navigator as Navigator & { wakeLock?: WakeLock };
      if (nav.wakeLock && typeof nav.wakeLock.request === 'function') {
        this.wakeLockSentinel = await nav.wakeLock.request('screen');
      }
    } catch {
      /* unsupported or denied — ignore */
    }
  }

  private startKeepalive(): void {
    if (this.keepaliveVideo) return;
    try {
      const video = document.createElement('video');
      video.src = new URL('keepalive.mp4', document.baseURI).href;
      video.muted = true;
      video.loop = true;
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('aria-hidden', 'true');
      video.style.cssText =
        'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
      document.body.appendChild(video);
      const result = video.play();
      if (result && typeof result.catch === 'function') result.catch(() => undefined);
      this.keepaliveVideo = video;
    } catch {
      /* ignore */
    }
  }

  private toast(level: ToastLevel, message: string): void {
    if (this.toastHandler) this.toastHandler(level, message);
  }

  private emit(): void {
    this.store.set({
      isPlaying: this.isPlaying,
      audioUnlocked: this.audioUnlocked,
      currentItem: this.queue[this.currentIndex] ?? null,
      currentIndex: this.currentIndex,
      currentTimeSec: this.currentTimeSec,
      durationSec: this.durationSec,
      queue: this.queue.slice(),
      loopMode: this.loopMode,
      shuffle: this.shuffle,
      connectedRemotesCount: this.connectedRemotesCount,
      isYoutubeActive: this.isYoutubeActive,
    });
  }
}
