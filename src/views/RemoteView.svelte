<script lang="ts">
  // Remote (phone) view: pair with the TV over WebRTC, authenticate, then
  // control playback and the queue. See SPEC.md §8.
  import { untrack } from 'svelte';
  import { RemotePeerClient } from '../core/peerManager';
  import { hashPassphrase } from '../core/hash';
  import { parseYouTubeUrl } from '../core/youtubeParser';
  import { connectionInfo, diagLog, diagLogStore } from '../core/diagnostics';
  import {
    acquireLocalNetworkAssist,
    getMeteredConfig,
    getTurnOverride,
    localNetworkAssistActive,
    setMeteredConfig,
    setTurnOverride,
  } from '../core/ice';
  import { TOAST_DURATION_MS } from '../config/defaults';
  import {
    clearRemoteSavedPassphrase,
    generateId,
    getRemoteSavedPassphrase,
    getSavedRoomId,
    setRemoteSavedPassphrase,
    setSavedRoomId,
  } from '../core/storage';
  import type {
    AuthMode,
    HostMessage,
    LoopMode,
    PlaybackSnapshot,
    QueueItem,
    ToastLevel,
    TrackSource,
  } from '../core/types';

  // --- small pure helpers --------------------------------------------------

  const NICKNAME_KEY = 'remote_nickname';
  const DEFAULT_NICKNAME = 'Phone';

  type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';
  type AuthPhase = 'waiting' | 'setup' | 'login' | 'authed';
  type AddTab = 'youtube' | 'upload';
  type YtKind = 'video' | 'playlist';

  interface ToastMsg {
    id: string;
    level: ToastLevel;
    message: string;
  }

  function isYtSource(source: TrackSource): boolean {
    return source === 'youtube_video' || source === 'youtube_playlist';
  }

  function badgeFor(source: TrackSource): string {
    return isYtSource(source) ? 'YouTube' : 'File';
  }

  function loopLabel(mode: LoopMode): string {
    if (mode === 'queue') return 'Queue';
    if (mode === 'one') return 'One';
    return 'Off';
  }

  function nextLoop(mode: LoopMode): LoopMode {
    if (mode === 'none') return 'queue';
    if (mode === 'queue') return 'one';
    return 'none';
  }

  function formatTime(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const total = Math.floor(sec);
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
  }

  function loadNickname(): string {
    try {
      if (typeof window === 'undefined') return DEFAULT_NICKNAME;
      const stored = window.localStorage.getItem(NICKNAME_KEY);
      return stored && stored.trim() ? stored : DEFAULT_NICKNAME;
    } catch {
      return DEFAULT_NICKNAME;
    }
  }

  function saveNickname(name: string): void {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(NICKNAME_KEY, name);
    } catch {
      /* storage unavailable — ignore */
    }
  }

  /** Read `?room=` from the hash URL (`#/remote?room=xxxx`). */
  function readRoomFromHash(): string {
    try {
      if (typeof window === 'undefined') return '';
      const hash = window.location.hash || '';
      const queryIndex = hash.indexOf('?');
      if (queryIndex < 0) return '';
      return (new URLSearchParams(hash.slice(queryIndex + 1)).get('room') ?? '').trim();
    } catch {
      return '';
    }
  }

  // --- reactive state ------------------------------------------------------

  const initialNickname = loadNickname();

  let roomId = $state('');
  let manualRoomInput = $state('');
  let status = $state<ConnectionStatus>('disconnected');
  let authPhase = $state<AuthPhase>('waiting');
  let authError = $state<string | null>(null);
  let authBusy = $state(false);
  let passphraseInput = $state('');
  let nickname = $state(initialNickname);
  let nicknameInput = $state(initialNickname);

  let snapshot = $state<PlaybackSnapshot | null>(null);
  let toasts = $state<ToastMsg[]>([]);

  let seekValue = $state(0);
  let isSeeking = $state(false);

  let addTab = $state<AddTab>('youtube');
  let ytUrl = $state('');
  let ytBusy = $state(false);

  let uploading = $state(false);
  let uploadCurrent = $state(0);
  let uploadTotal = $state(0);
  let uploadSent = $state(0);
  let uploadBytes = $state(0);
  let uploadFileName = $state('');

  let confirmClear = $state(false);
  let connectingSec = $state(0);

  // Pre-fill the TURN override fields from anything saved previously.
  const existingTurn = getTurnOverride();
  let turnUrl = $state(existingTurn[0] ? String(existingTurn[0].urls) : '');
  let turnUser = $state(existingTurn[0]?.username ?? '');
  let turnPass = $state(existingTurn[0]?.credential ?? '');
  let assistBusy = $state(false);
  let assistActive = $state(localNetworkAssistActive());

  // Metered free relay (no credit card) — app name + credential-scoped API key.
  const existingMetered = getMeteredConfig();
  let meteredApp = $state(existingMetered?.app ?? '');
  let meteredKey = $state(existingMetered?.apiKey ?? '');

  // Non-reactive internals (never rendered directly).
  let client: RemotePeerClient | null = null;
  let pendingHash: string | null = null;
  /** Timestamp of the last moment we were connected; 0 while stuck. */
  let stuckSince = 0;
  const toastTimers = new Set<ReturnType<typeof setTimeout>>();

  // --- derived -------------------------------------------------------------

  const currentItem = $derived(snapshot?.currentItem ?? null);
  const queue = $derived(snapshot?.queue ?? []);
  const currentIndex = $derived(snapshot?.currentIndex ?? -1);
  const isPlaying = $derived(snapshot?.isPlaying ?? false);
  const durationSec = $derived(snapshot?.durationSec ?? 0);
  const loopMode = $derived(snapshot?.loopMode ?? 'none');
  const shuffle = $derived(snapshot?.shuffle ?? false);
  const audioUnlocked = $derived(snapshot?.audioUnlocked ?? false);
  const scrubMax = $derived(Math.max(durationSec, 1));
  const canControl = $derived(authPhase === 'authed' && status === 'connected');
  const isYtCurrent = $derived(currentItem !== null && isYtSource(currentItem.source));
  const parsedYt = $derived(parseYouTubeUrl(ytUrl));
  const progressPct = $derived(uploadBytes > 0 ? Math.round((uploadSent / uploadBytes) * 100) : 0);
  const statusText = $derived(
    status === 'connected'
      ? 'Connected to TV'
      : status === 'connecting'
        ? 'Connecting…'
        : 'Disconnected (Retrying…)',
  );

  // --- toasts --------------------------------------------------------------

  function pushToast(level: ToastLevel, message: string): void {
    const id = generateId('toast_');
    toasts = [...toasts, { id, level, message }];
    const timer = setTimeout(() => {
      toastTimers.delete(timer);
      toasts = toasts.filter((t) => t.id !== id);
    }, TOAST_DURATION_MS);
    toastTimers.add(timer);
  }

  // --- client lifecycle ----------------------------------------------------

  function startClient(room: string): void {
    if (client) return;
    client = new RemotePeerClient({
      roomId: room,
      // The constructor nickname is only a fallback label; the real nickname
      // travels with each AUTH_* message.
      nickname: loadNickname(),
      onMessage: handleMessage,
      onStatusChange: (next) => {
        status = next;
      },
    });
    void client.connect();
  }

  function stopClient(): void {
    client?.disconnect();
    client = null;
    for (const timer of toastTimers) clearTimeout(timer);
    toastTimers.clear();
  }

  function resolveAndStart(): void {
    const room = readRoomFromHash() || getSavedRoomId() || '';
    if (!room) return; // Fall back to the manual room-entry form.
    roomId = room;
    setSavedRoomId(room);
    startClient(room);
  }

  function submitRoom(event: SubmitEvent): void {
    event.preventDefault();
    const room = manualRoomInput.trim();
    if (!room) return;
    roomId = room;
    setSavedRoomId(room);
    startClient(room);
  }

  function reconnect(): void {
    if (!client) return;
    diagLog('ui', 'manual reconnect requested');
    status = 'connecting';
    client.disconnect();
    void client.connect();
  }

  // --- diagnostics ---------------------------------------------------------

  function clock(t: number): string {
    const d = new Date(t);
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function buildDiagnosticsText(): string {
    const info = $connectionInfo;
    const lines = [
      `role=${info.role} room=${roomId} self=${info.peerId || '-'} target=${info.targetId || '-'}`,
      `signaling=${info.signaling} data=${info.data}`,
      `ice=${info.iceConnection} gather=${info.iceGathering} conn=${info.connectionState}`,
      `candidates=${info.candidates}`,
      `lastError=${info.lastError || '(none)'}`,
      `secureContext=${window.isSecureContext} ua=${navigator.userAgent}`,
      '--- log ---',
      ...$diagLogStore.map((e) => `${clock(e.t)} [${e.scope}] ${e.message}`),
    ];
    return lines.join('\n');
  }

  function copyDiagnostics(): void {
    const text = buildDiagnosticsText();
    const clipboard = navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      void clipboard.writeText(text).then(
        () => pushToast('info', 'Diagnostics copied'),
        () => pushToast('warn', 'Clipboard blocked — read the panel instead'),
      );
    } else {
      pushToast('warn', 'Clipboard needs HTTPS — read the panel instead');
    }
  }

  function saveTurnAndReconnect(): void {
    const urls = turnUrl
      .split(/[\n,]+/)
      .map((value) => value.trim())
      .filter(Boolean);
    if (urls.length === 0) {
      pushToast('warn', 'Enter a TURN relay URL first');
      return;
    }
    const server: RTCIceServer = { urls: urls.length === 1 ? urls[0] : urls };
    if (turnUser.trim()) {
      server.username = turnUser.trim();
      server.credential = turnPass;
    }
    setTurnOverride([server]);
    diagLog('ui', `saved TURN relay: ${urls.join(', ')}`);
    pushToast('info', 'Relay saved — reconnecting');
    reconnect();
  }

  function clearTurnAndReconnect(): void {
    setTurnOverride(null);
    turnUrl = '';
    turnUser = '';
    turnPass = '';
    diagLog('ui', 'cleared TURN relay override');
    pushToast('info', 'Relay cleared — reconnecting');
    reconnect();
  }

  /** Pre-fill the custom TURN fields with the relay that ships in the build. */
  function fillBuiltinRelay(): void {
    turnUrl = [
      'turn:eu-central.relay.metered.ca:80?transport=tcp',
      'turns:eu-central.relay.metered.ca:443?transport=tcp',
    ].join(',');
    turnUser = 'fb028a5b077a6a20214b57f9';
    turnPass = 'H2+/F1DJKsYvcqbe';
    pushToast('info', 'Built-in relay filled in — tap “Save relay & reconnect”');
  }

  function saveMeteredAndReconnect(): void {
    const app = meteredApp.trim();
    const apiKey = meteredKey.trim();
    if (!app || !apiKey) {
      pushToast('warn', 'Enter both the Metered app name and API key');
      return;
    }
    setMeteredConfig({ app, apiKey });
    diagLog('ui', `saved Metered relay config for app "${app}"`);
    pushToast('info', 'Metered relay saved — reconnecting');
    reconnect();
  }

  function clearMeteredAndReconnect(): void {
    setMeteredConfig(null);
    meteredApp = '';
    meteredKey = '';
    diagLog('ui', 'cleared Metered relay config');
    pushToast('info', 'Metered relay cleared — reconnecting');
    reconnect();
  }

  async function improveLocalConnection(): Promise<void> {
    if (assistBusy) return;
    assistBusy = true;
    const ok = await acquireLocalNetworkAssist();
    assistBusy = false;
    assistActive = localNetworkAssistActive();
    diagLog('ui', `local-network assist ${ok ? 'granted (real host candidates)' : 'denied/unavailable'}`);
    pushToast(
      ok ? 'info' : 'warn',
      ok
        ? 'Direct connection enabled — reconnecting with your local address'
        : 'Permission denied — the direct assist needs mic access',
    );
    if (ok) reconnect();
  }

  // Count how long we have been unable to reach the TV so we can nudge the user.
  // A persistent start stamp means brief signaling retries don't reset the clock.
  $effect(() => {
    if (status === 'connected') {
      stuckSince = 0;
      connectingSec = 0;
      return;
    }
    if (stuckSince === 0) stuckSince = Date.now();
    const tick = (): void => {
      connectingSec = Math.round((Date.now() - stuckSince) / 1000);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  });

  // --- host messages -------------------------------------------------------

  function handleMessage(message: HostMessage): void {
    switch (message.type) {
      case 'AUTH_CHALLENGE':
        handleChallenge(message.mode);
        break;
      case 'AUTH_OK':
        handleAuthOk(message.nickname);
        break;
      case 'AUTH_FAILED':
        handleAuthFailed(message.reason);
        break;
      case 'STATE_SYNC':
        snapshot = message.snapshot;
        break;
      case 'TOAST':
        pushToast(message.level, message.message);
        break;
      case 'FILE_ACK':
        // Resolved inside RemotePeerClient.uploadFile().
        break;
      default:
        break;
    }
  }

  function handleChallenge(mode: AuthMode): void {
    if (mode === 'SETUP_REQUIRED') {
      // Fresh TV, or the TV's passphrase was reset.
      authPhase = 'setup';
      authError = null;
      return;
    }
    const saved = roomId ? getRemoteSavedPassphrase(roomId) : null;
    if (saved) {
      // Re-authenticate silently — a reconnect re-issues the challenge.
      client?.send({ type: 'AUTH_LOGIN', passphraseHash: saved, nickname });
      if (authPhase !== 'authed') authPhase = 'waiting';
    } else if (authPhase !== 'authed') {
      authPhase = 'login';
    }
  }

  function handleAuthOk(serverNickname?: string): void {
    authPhase = 'authed';
    authError = null;
    if (roomId && pendingHash) {
      setRemoteSavedPassphrase(roomId, pendingHash);
      pendingHash = null;
    }
    if (serverNickname && serverNickname.trim()) {
      nickname = serverNickname.trim();
      saveNickname(nickname);
    }
  }

  function handleAuthFailed(reason: string): void {
    authError = reason || 'Authentication failed';
    if (roomId) clearRemoteSavedPassphrase(roomId);
    pendingHash = null;
    passphraseInput = '';
    authPhase = 'login';
  }

  // --- auth actions --------------------------------------------------------

  async function submitSetup(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const passphrase = passphraseInput;
    if (!passphrase) {
      authError = 'Please choose a passphrase.';
      return;
    }
    const name = nicknameInput.trim() || DEFAULT_NICKNAME;
    authBusy = true;
    try {
      const hash = await hashPassphrase(passphrase);
      nickname = name;
      saveNickname(name);
      pendingHash = hash;
      authError = null;
      passphraseInput = '';
      authPhase = 'waiting';
      client?.send({ type: 'AUTH_SET', passphraseHash: hash, nickname: name });
    } finally {
      authBusy = false;
    }
  }

  async function submitLogin(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const passphrase = passphraseInput;
    if (!passphrase) {
      authError = 'Enter the TV passphrase.';
      return;
    }
    authBusy = true;
    try {
      const hash = await hashPassphrase(passphrase);
      pendingHash = hash;
      authError = null;
      passphraseInput = '';
      authPhase = 'waiting';
      client?.send({ type: 'AUTH_LOGIN', passphraseHash: hash, nickname });
    } finally {
      authBusy = false;
    }
  }

  function forgetPassphrase(): void {
    if (roomId) clearRemoteSavedPassphrase(roomId);
    pendingHash = null;
    passphraseInput = '';
    authError = null;
    authPhase = 'login';
  }

  // --- playback actions ----------------------------------------------------

  function togglePlay(): void {
    client?.send({ type: isPlaying ? 'CMD_PAUSE' : 'CMD_PLAY' });
  }

  function prevTrack(): void {
    client?.send({ type: 'CMD_PREV' });
  }

  function nextTrack(): void {
    client?.send({ type: 'CMD_NEXT' });
  }

  function cycleLoop(): void {
    client?.send({ type: 'CMD_SET_LOOP', loopMode: nextLoop(loopMode) });
  }

  function toggleShuffle(): void {
    client?.send({ type: 'CMD_SET_SHUFFLE', shuffle: !shuffle });
  }

  function onSeekCommit(): void {
    if (!isSeeking) return;
    isSeeking = false;
    client?.send({ type: 'CMD_SEEK', timeSec: seekValue });
  }

  // --- queue actions -------------------------------------------------------

  function playIndex(index: number): void {
    client?.send({ type: 'CMD_PLAY_INDEX', index });
  }

  function moveItem(from: number, direction: number): void {
    const to = from + direction;
    if (to < 0 || to >= queue.length) return;
    client?.send({ type: 'QUEUE_REORDER', fromIndex: from, toIndex: to });
  }

  function removeItem(id: string): void {
    client?.send({ type: 'QUEUE_REMOVE', id });
  }

  function clearQueue(): void {
    client?.send({ type: 'QUEUE_CLEAR' });
    confirmClear = false;
  }

  // --- YouTube -------------------------------------------------------------

  async function fetchVideoTitle(videoId: string): Promise<string | null> {
    try {
      const target = `https://www.youtube.com/watch?v=${videoId}`;
      const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(target)}&format=json`;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
      try {
        const response = await fetch(url, controller ? { signal: controller.signal } : undefined);
        if (!response.ok) return null;
        const data: unknown = await response.json();
        if (data && typeof data === 'object') {
          const title = (data as { title?: unknown }).title;
          if (typeof title === 'string' && title.trim()) return title.trim();
        }
        return null;
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    } catch {
      return null;
    }
  }

  async function queueYouTube(kind: YtKind): Promise<void> {
    const parsed = parseYouTubeUrl(ytUrl);
    const id = kind === 'playlist' ? parsed.playlistId : parsed.videoId;
    if (!id) return;
    ytBusy = true;
    try {
      let title = kind === 'playlist' ? `YouTube playlist ${id}` : `YouTube video ${id}`;
      if (kind === 'video') {
        const fetched = await fetchVideoTitle(id);
        if (fetched) title = fetched;
      }
      const item: QueueItem = {
        id: generateId('yt_'),
        title,
        source: kind === 'playlist' ? 'youtube_playlist' : 'youtube_video',
        urlOrId: id,
        addedBy: nickname,
        addedAt: Date.now(),
      };
      client?.send({ type: 'QUEUE_ADD', item });
      pushToast('info', `Queued: ${title}`);
      ytUrl = '';
    } finally {
      ytBusy = false;
    }
  }

  // --- file uploads --------------------------------------------------------

  async function handleFiles(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    const activeClient = client;
    if (!activeClient || !activeClient.connected) {
      pushToast('error', 'Not connected to the TV.');
      return;
    }
    const list: File[] = [];
    for (let i = 0; i < files.length; i++) list.push(files[i]);

    uploading = true;
    uploadTotal = list.length;
    uploadCurrent = 0;
    try {
      for (let i = 0; i < list.length; i++) {
        const file = list[i];
        uploadCurrent = i + 1;
        uploadFileName = file.name;
        uploadSent = 0;
        uploadBytes = file.size;
        const item = await activeClient.uploadFile(file, (sent, total) => {
          uploadSent = sent;
          uploadBytes = total;
        });
        if (item) pushToast('info', `Uploaded: ${item.title}`);
        else pushToast('error', `Upload failed: ${file.name}`);
      }
    } finally {
      uploading = false;
      uploadCurrent = 0;
      uploadTotal = 0;
      uploadSent = 0;
      uploadBytes = 0;
      uploadFileName = '';
    }
  }

  // --- lifecycle effects ---------------------------------------------------

  // Create the peer client once on mount. `untrack` keeps this effect from
  // re-running when reactive state it happens to touch (e.g. nickname) changes.
  $effect(() => {
    untrack(() => resolveAndStart());
    return () => stopClient();
  });

  // Mirror the TV's playhead unless the user is actively scrubbing.
  $effect(() => {
    const current = snapshot;
    if (!current || isSeeking) return;
    seekValue = current.currentTimeSec;
  });

  // The mic permission that unlocks real LAN IPs needs a user gesture on some
  // browsers (notably Safari). Fall back to asking on the first tap/keystroke
  // while we are still trying to reach the TV.
  $effect(() => {
    const onFirstGesture = (): void => {
      if (status === 'connected' || localNetworkAssistActive()) return;
      void improveLocalConnection();
    };
    window.addEventListener('pointerdown', onFirstGesture);
    window.addEventListener('keydown', onFirstGesture);
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  });
</script>

<div class="remote">
  {#if !roomId}
    <section class="card room-setup">
      <h1>Connect to TV</h1>
      <p class="muted">Enter the Room ID shown on your TV to pair this phone.</p>
      <form class="stack" onsubmit={submitRoom}>
        <label class="field">
          Room ID
          <input
            type="text"
            bind:value={manualRoomInput}
            placeholder="tv-xxxxxxxx"
            autocapitalize="off"
            spellcheck="false"
          />
        </label>
        <button type="submit" disabled={!manualRoomInput.trim()}>Connect</button>
      </form>
    </section>
  {:else}
    <header
      class="banner"
      class:ok={status === 'connected'}
      class:bad={status === 'disconnected'}
      class:connecting={status === 'connecting'}
    >
      <div class="banner-left">
        <span class="dot" aria-hidden="true"></span>
        <span class="status-text">{statusText}</span>
      </div>
      <div class="banner-right">
        <span class="room" title={roomId}>{roomId}</span>
        <button type="button" class="reconnect" onclick={reconnect}>
          {status === 'connecting' ? 'Retry' : 'Reconnect'}
        </button>
      </div>
    </header>

    {#if status !== 'connected' && connectingSec >= 6}
      <div class="direct-help">
        <p class="hint warn">
          Still trying to reach the TV after {connectingSec}s. Your phone may be hiding its
          local address behind a random name that some Wi‑Fi networks can’t resolve.
        </p>
        {#if assistActive}
          <p class="hint">Direct connection enabled — waiting for the TV…</p>
        {:else}
          <button
            type="button"
            class="direct-btn"
            onclick={improveLocalConnection}
            disabled={assistBusy}
          >
            {assistBusy ? 'Requesting…' : 'Enable direct connection'}
          </button>
          <p class="hint">
            Allow microphone access when asked — it is only used to reveal your phone’s
            local address so it can reach the TV directly. Nothing is recorded or sent.
          </p>
        {/if}
      </div>
    {/if}

    {#if authPhase === 'authed'}
      <!-- Dashboard ------------------------------------------------------- -->
      <section class="card now-playing">
        <div class="np-head">
          <div class="np-title-wrap">
            <span class="np-title">{currentItem?.title ?? 'Nothing playing'}</span>
            {#if currentItem}
              <span class="badge" class:yt={isYtCurrent}>{badgeFor(currentItem.source)}</span>
            {/if}
          </div>
          <span class="np-time">{formatTime(seekValue)} / {formatTime(durationSec)}</span>
        </div>

        <input
          class="scrubber"
          type="range"
          min="0"
          max={scrubMax}
          step="1"
          value={seekValue}
          aria-label="Seek position"
          disabled={!canControl || !currentItem}
          oninput={(event) => {
            seekValue = Number(event.currentTarget.value);
            isSeeking = true;
          }}
          onchange={onSeekCommit}
          onpointerup={onSeekCommit}
        />

        <div class="controls">
          <button type="button" onclick={prevTrack} disabled={!canControl} aria-label="Previous track">
            ⏮
          </button>
          <button
            type="button"
            class="play"
            onclick={togglePlay}
            disabled={!canControl}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? '⏸' : '▶'}
          </button>
          <button type="button" onclick={nextTrack} disabled={!canControl} aria-label="Next track">
            ⏭
          </button>
        </div>

        <div class="toggles">
          <button type="button" class:on={loopMode !== 'none'} onclick={cycleLoop} disabled={!canControl}>
            Loop: {loopLabel(loopMode)}
          </button>
          <button type="button" class:on={shuffle} onclick={toggleShuffle} disabled={!canControl}>
            Shuffle: {shuffle ? 'On' : 'Off'}
          </button>
        </div>

        {#if snapshot && !audioUnlocked}
          <p class="hint warn">Tap “Start Audio” on the TV to begin playback.</p>
        {/if}
      </section>

      <section class="card add">
        <div class="tabs">
          <button
            type="button"
            class="tab"
            class:active={addTab === 'youtube'}
            aria-pressed={addTab === 'youtube'}
            onclick={() => (addTab = 'youtube')}
          >
            YouTube
          </button>
          <button
            type="button"
            class="tab"
            class:active={addTab === 'upload'}
            aria-pressed={addTab === 'upload'}
            onclick={() => (addTab = 'upload')}
          >
            Upload File
          </button>
        </div>

        {#if addTab === 'youtube'}
          <input
            type="url"
            bind:value={ytUrl}
            placeholder="Paste a youtube.com / youtu.be / music.youtube.com link"
            inputmode="url"
            autocapitalize="off"
            spellcheck="false"
          />
          {#if ytUrl.trim()}
            {#if parsedYt.videoId && parsedYt.playlistId}
              <div class="yt-row">
                <button type="button" onclick={() => queueYouTube('video')} disabled={!canControl || ytBusy}>
                  Queue Video
                </button>
                <button type="button" onclick={() => queueYouTube('playlist')} disabled={!canControl || ytBusy}>
                  Queue Full Playlist
                </button>
              </div>
            {:else if parsedYt.videoId}
              <div class="yt-row">
                <button type="button" onclick={() => queueYouTube('video')} disabled={!canControl || ytBusy}>
                  Queue Video
                </button>
              </div>
            {:else if parsedYt.playlistId}
              <div class="yt-row">
                <button type="button" onclick={() => queueYouTube('playlist')} disabled={!canControl || ytBusy}>
                  Queue Full Playlist
                </button>
              </div>
            {:else}
              <p class="err">That doesn’t look like a valid YouTube link.</p>
            {/if}
          {/if}
        {:else}
          <label class="file-drop">
            <input
              type="file"
              accept=".mp3,.m4a,audio/mpeg,audio/mp4"
              multiple
              disabled={uploading || !canControl}
              onchange={(event) => {
                void handleFiles(event.currentTarget.files);
              }}
            />
            <span>{uploading ? 'Uploading…' : 'Choose .mp3 / .m4a files'}</span>
          </label>
          {#if uploading}
            <div
              class="progress"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow={progressPct}
            >
              <div class="progress-bar" style="width: {progressPct}%"></div>
            </div>
            <p class="hint">
              {uploadFileName} · {formatBytes(uploadSent)} / {formatBytes(uploadBytes)} · {uploadCurrent}/{uploadTotal}
            </p>
          {/if}
        {/if}
      </section>

      <section class="card queue">
        <div class="queue-head">
          <h2>Up Next <span class="count">{queue.length}</span></h2>
          {#if queue.length > 0}
            {#if confirmClear}
              <div class="confirm">
                <span>Clear all?</span>
                <button type="button" class="danger" onclick={clearQueue} disabled={!canControl}>Yes</button>
                <button type="button" onclick={() => (confirmClear = false)}>No</button>
              </div>
            {:else}
              <button
                type="button"
                class="link danger-text"
                onclick={() => (confirmClear = true)}
                disabled={!canControl}
              >
                Clear queue
              </button>
            {/if}
          {/if}
        </div>

        {#if queue.length === 0}
          <p class="muted">The queue is empty. Add a YouTube link or upload a file above.</p>
        {:else}
          <ul class="queue-list">
            {#each queue as item, index (item.id)}
              <li class="q-row" class:current={index === currentIndex}>
                <button type="button" class="q-main" onclick={() => playIndex(index)} disabled={!canControl}>
                  <span class="q-index">{index === currentIndex ? '▶' : index + 1}</span>
                  <span class="q-title">{item.title}</span>
                  <span class="badge" class:yt={isYtSource(item.source)}>{badgeFor(item.source)}</span>
                </button>
                <div class="q-actions">
                  <button
                    type="button"
                    onclick={() => moveItem(index, -1)}
                    disabled={index === 0 || !canControl}
                    aria-label="Move up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    onclick={() => moveItem(index, 1)}
                    disabled={index === queue.length - 1 || !canControl}
                    aria-label="Move down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onclick={() => removeItem(item.id)}
                    disabled={!canControl}
                    aria-label="Remove from queue"
                  >
                    ×
                  </button>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {:else}
      <!-- Auth ------------------------------------------------------------- -->
      <section class="card auth">
        {#if authPhase === 'waiting'}
          <h2>Connecting…</h2>
          <p class="muted">Handshaking with your TV. Keep this page open.</p>
        {:else if authPhase === 'setup'}
          <h2>Welcome!</h2>
          <p class="muted">Set a passphrase to protect your TV:</p>
          <form class="stack" onsubmit={submitSetup}>
            <label class="field">
              Passphrase
              <input type="password" bind:value={passphraseInput} autocomplete="new-password" />
            </label>
            <label class="field">
              Device nickname (optional)
              <input type="text" bind:value={nicknameInput} maxlength={24} />
            </label>
            {#if authError}
              <p class="err">{authError}</p>
            {/if}
            <button type="submit" disabled={authBusy}>{authBusy ? 'Setting up…' : 'Set passphrase & connect'}</button>
          </form>
        {:else}
          <h2>Enter passphrase</h2>
          <p class="muted">This TV is protected. Enter its passphrase to connect.</p>
          <form class="stack" onsubmit={submitLogin}>
            <label class="field">
              Passphrase
              <input type="password" bind:value={passphraseInput} autocomplete="current-password" />
            </label>
            {#if authError}
              <p class="err">{authError}</p>
            {/if}
            <button type="submit" disabled={authBusy}>{authBusy ? 'Checking…' : 'Unlock'}</button>
          </form>
          <button type="button" class="link" onclick={forgetPassphrase}>Forget saved passphrase</button>
        {/if}
      </section>
    {/if}

    <details class="diag">
      <summary>Diagnostics</summary>
      <div class="diag-grid">
        <span>Status</span><span>{statusText}</span>
        <span>Room</span><span>{roomId}</span>
        <span>This device</span><span>{$connectionInfo.peerId || '—'}</span>
        <span>Signaling</span><span>{$connectionInfo.signaling}</span>
        <span>Data channel</span><span>{$connectionInfo.data}</span>
        <span>ICE</span><span>{$connectionInfo.iceConnection} (gather: {$connectionInfo.iceGathering}, conn: {$connectionInfo.connectionState})</span>
        <span>Candidates</span><span>{$connectionInfo.candidates}</span>
        <span>Direct assist</span><span>{assistActive ? 'on — real LAN IPs' : 'off — mDNS names only'}</span>
        <span>Last error</span><span>{$connectionInfo.lastError || '—'}</span>
      </div>
      <button type="button" class="link" onclick={copyDiagnostics}>Copy diagnostics</button>

      <details class="diag-adv">
        <summary>Advanced connection help</summary>
        <p class="muted">
          If the phone stays on “Connecting…”, the TV and phone can’t reach each other directly.
          Try the local-network assist, or paste a TURN relay.
        </p>
        <button type="button" class="link" onclick={improveLocalConnection} disabled={assistBusy}>
          {assistBusy ? 'Requesting…' : 'Improve local connection (asks for mic access)'}
        </button>

        <div class="diag-adv-block">
          <strong>Metered free relay (no credit card)</strong>
          <p class="muted">
            Create a free account at metered.ca, open <em>TURN Server → Credentials</em>, then paste
            the app name and API key here. The app fetches a ready-to-use relay automatically.
          </p>
          <label class="field">
            Metered app name
            <input
              type="text"
              bind:value={meteredApp}
              placeholder="myapp"
              autocapitalize="off"
              spellcheck="false"
            />
          </label>
          <label class="field">
            API key
            <input type="password" bind:value={meteredKey} autocomplete="off" spellcheck="false" />
          </label>
          <div class="diag-adv-actions">
            <button type="button" onclick={saveMeteredAndReconnect}>Save relay &amp; reconnect</button>
            <button type="button" class="link" onclick={clearMeteredAndReconnect}>Clear</button>
          </div>
        </div>

        <details class="diag-adv-block">
          <summary>Or paste a custom TURN relay</summary>
          <div class="stack">
            <p class="muted">
              A relay is already built in (Metered, TCP/TLS) and used automatically only when a
              direct connection fails. If you ever need to enter it by hand, fill it in below.
            </p>
            <button type="button" class="link" onclick={fillBuiltinRelay}>
              Fill in the built-in relay
            </button>
            <label class="field">
              TURN relay URL(s)
              <input
                type="text"
                bind:value={turnUrl}
                placeholder="turn:host:3478"
                autocapitalize="off"
                spellcheck="false"
              />
            </label>
            <label class="field">
              Username (optional)
              <input type="text" bind:value={turnUser} autocapitalize="off" spellcheck="false" />
            </label>
            <label class="field">
              Password (optional)
              <input type="password" bind:value={turnPass} autocomplete="off" />
            </label>
            <div class="diag-adv-actions">
              <button type="button" onclick={saveTurnAndReconnect}>Save relay &amp; reconnect</button>
              <button type="button" class="link" onclick={clearTurnAndReconnect}>Clear</button>
            </div>
          </div>
        </details>
      </details>

      <ol class="diag-log">
        {#each [...$diagLogStore].reverse() as entry, i (i)}
          <li>
            <span class="diag-time">{clock(entry.t)}</span>
            <span class="diag-scope">[{entry.scope}]</span>
            {entry.message}
          </li>
        {/each}
      </ol>
    </details>
  {/if}

  <div class="toasts" aria-live="polite">
    {#each toasts as toast (toast.id)}
      <div
        class="toast"
        class:info={toast.level === 'info'}
        class:warn={toast.level === 'warn'}
        class:error={toast.level === 'error'}
      >
        {toast.message}
      </div>
    {/each}
  </div>
</div>

<style>
  .remote {
    height: 100%;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: calc(12px + env(safe-area-inset-top, 0px))
      calc(14px + env(safe-area-inset-right, 0px)) calc(28px + env(safe-area-inset-bottom, 0px))
      calc(14px + env(safe-area-inset-left, 0px));
    background: radial-gradient(1200px 800px at 50% -10%, #12162a 0%, var(--bg) 55%);
  }

  h1,
  h2 {
    margin: 0 0 6px;
    font-size: 1.05rem;
  }

  .card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 14px;
  }

  .room-setup {
    margin-top: 10vh;
  }

  .muted {
    color: var(--fg-muted);
    font-size: 0.9rem;
    margin: 6px 0;
  }

  .err {
    color: var(--danger);
    font-size: 0.85rem;
    margin: 6px 0;
  }

  .hint {
    color: var(--fg-muted);
    font-size: 0.8rem;
    margin: 10px 0 0;
    line-height: 1.4;
  }

  .hint.warn {
    color: var(--warn);
  }

  .direct-help {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    border: 1px solid rgba(255, 200, 97, 0.5);
    border-radius: var(--radius);
    background: rgba(255, 200, 97, 0.08);
  }

  .direct-help .hint {
    margin: 0;
  }

  .direct-btn {
    background: var(--accent);
    border-color: transparent;
    color: #05122b;
  }

  .stack {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 10px;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 0.85rem;
    color: var(--fg-muted);
  }

  input[type='text'],
  input[type='password'],
  input[type='url'] {
    width: 100%;
    min-height: 44px;
    padding: 0 12px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }

  button {
    min-height: 44px;
    padding: 0 14px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--bg-elev-2);
    color: var(--fg);
    font-weight: 600;
    transition:
      filter 0.15s ease,
      transform 0.05s ease;
  }

  button:active {
    transform: scale(0.97);
  }

  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  /* --- connection banner --- */

  .banner {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: var(--radius);
  }

  .banner-left,
  .banner-right {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
    background: var(--warn);
  }

  .banner.ok .dot {
    background: var(--ok);
  }

  .banner.bad .dot {
    background: var(--danger);
  }

  .banner.connecting .dot {
    animation: pulse 1.2s ease-in-out infinite;
  }

  @keyframes pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.35;
    }
  }

  .status-text {
    font-weight: 600;
    font-size: 0.9rem;
  }

  .room {
    max-width: 42vw;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .reconnect {
    font-size: 0.8rem;
    padding: 0 12px;
  }

  /* --- now playing --- */

  .np-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }

  .np-title-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .np-title {
    font-size: 1.05rem;
    font-weight: 700;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .np-time {
    flex: none;
    font-size: 0.8rem;
    color: var(--fg-muted);
    font-variant-numeric: tabular-nums;
  }

  .badge {
    flex: none;
    font-size: 0.65rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    padding: 2px 7px;
    border-radius: 999px;
    border: 1px solid var(--border);
    color: var(--fg-muted);
  }

  .badge.yt {
    color: #ff7b7b;
    border-color: rgba(255, 107, 107, 0.45);
  }

  .scrubber {
    width: 100%;
    height: 44px;
    margin-top: 4px;
    background: transparent;
    accent-color: var(--accent);
  }

  .controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    margin-top: 2px;
  }

  .controls button {
    min-width: 68px;
    font-size: 1.2rem;
  }

  .play {
    min-width: 84px;
    background: var(--accent);
    border-color: transparent;
    color: #05122b;
  }

  .toggles {
    display: flex;
    gap: 10px;
    margin-top: 10px;
  }

  .toggles button {
    flex: 1;
    font-size: 0.85rem;
  }

  .toggles button.on {
    border-color: var(--accent);
    color: var(--accent);
    background: rgba(110, 168, 254, 0.12);
  }

  /* --- add music --- */

  .tabs {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
  }

  .tab {
    flex: 1;
  }

  .tab.active {
    border-color: var(--accent);
    color: var(--accent);
    background: rgba(110, 168, 254, 0.12);
  }

  .yt-row {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }

  .yt-row button {
    flex: 1;
  }

  .file-drop {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 56px;
    border: 1px dashed var(--border);
    border-radius: 12px;
    color: var(--fg-muted);
    cursor: pointer;
    text-align: center;
  }

  .file-drop input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
  }

  .progress {
    height: 8px;
    margin-top: 12px;
    border-radius: 999px;
    background: var(--bg-elev-2);
    overflow: hidden;
  }

  .progress-bar {
    height: 100%;
    background: linear-gradient(90deg, var(--accent), var(--accent-2));
    transition: width 0.1s linear;
  }

  /* --- queue --- */

  .queue-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .queue-head h2 {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
  }

  .count {
    font-size: 0.75rem;
    color: var(--fg-muted);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 1px 8px;
  }

  .confirm {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.85rem;
    color: var(--fg-muted);
  }

  .confirm button {
    padding: 0 12px;
    font-size: 0.8rem;
  }

  .confirm .danger {
    background: rgba(255, 107, 107, 0.15);
    border-color: rgba(255, 107, 107, 0.5);
    color: var(--danger);
  }

  .link {
    background: transparent;
    border: none;
    padding: 0;
    color: var(--accent);
    text-align: left;
  }

  .link.danger-text {
    color: var(--danger);
    font-size: 0.85rem;
  }

  .queue-list {
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .q-row {
    display: flex;
    align-items: stretch;
    gap: 6px;
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
    background: var(--bg);
  }

  .q-row.current {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px rgba(110, 168, 254, 0.35);
  }

  .q-main {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border: none;
    border-radius: 0;
    background: transparent;
    text-align: left;
    font-weight: 500;
  }

  .q-index {
    flex: none;
    width: 20px;
    text-align: center;
    font-size: 0.8rem;
    color: var(--fg-muted);
  }

  .q-row.current .q-index {
    color: var(--accent);
  }

  .q-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .q-actions {
    display: flex;
    flex: none;
  }

  .q-actions button {
    min-width: 44px;
    padding: 0;
    border: none;
    border-left: 1px solid var(--border);
    border-radius: 0;
    background: transparent;
    font-size: 1rem;
  }

  /* --- toasts --- */

  .toasts {
    position: fixed;
    left: 12px;
    right: 12px;
    bottom: calc(12px + env(safe-area-inset-bottom, 0px));
    z-index: 20;
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: none;
  }

  .toast {
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--bg-elev-2);
    border: 1px solid var(--border);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    animation: toast-in 0.18s ease-out;
  }

  .toast.info {
    border-color: rgba(110, 168, 254, 0.5);
  }

  .toast.warn {
    border-color: rgba(255, 200, 97, 0.6);
  }

  .toast.error {
    border-color: rgba(255, 107, 107, 0.6);
  }

  @keyframes toast-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  /* --- diagnostics --- */

  .diag {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-elev);
    padding: 10px 12px;
    font-size: 0.8rem;
  }

  .diag summary {
    cursor: pointer;
    color: var(--fg-muted);
    font-weight: 600;
  }

  .diag-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 10px;
    margin: 10px 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.72rem;
    word-break: break-word;
  }

  .diag-grid span:nth-child(odd) {
    color: var(--fg-muted);
  }

  .diag-log {
    margin: 8px 0 0;
    padding: 8px 8px 8px 26px;
    max-height: 220px;
    overflow: auto;
    background: var(--bg);
    border-radius: 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.72rem;
    line-height: 1.5;
  }

  .diag-time {
    color: var(--fg-muted);
  }

  .diag-scope {
    color: #6ea8fe;
  }

  .diag-adv {
    margin-top: 10px;
    border-top: 1px solid var(--border);
    padding-top: 8px;
  }

  .diag-adv summary {
    cursor: pointer;
    color: var(--fg-muted);
    font-weight: 600;
  }

  .diag-adv .muted {
    font-size: 0.75rem;
  }

  .diag-adv .field {
    font-size: 0.75rem;
  }

  .diag-adv-actions {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .diag-adv-block {
    margin-top: 10px;
    border-top: 1px dashed var(--border);
    padding-top: 8px;
  }

  .diag-adv-block > strong {
    display: block;
    margin-bottom: 4px;
    font-size: 0.8rem;
  }

  .diag-adv-block summary {
    cursor: pointer;
    color: var(--fg-muted);
    font-weight: 600;
    font-size: 0.8rem;
  }

  .diag-adv-block .field {
    font-size: 0.75rem;
  }
</style>
