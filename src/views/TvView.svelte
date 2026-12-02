<script lang="ts">
  // TV Mode root: owns the player engine + peer host and translates TV-remote
  // key presses into playback/overlay actions. All UI is layered on top of the
  // full-screen VisualStage.
  import { onMount } from 'svelte'
  import { writable } from 'svelte/store'
  import type { Readable } from 'svelte/store'
  import { PAIRING_HIDE_AFTER_AUTH_MS, TOAST_DURATION_MS } from '../config/defaults'
  import { PlayerEngine } from '../core/playerEngine'
  import { TvPeerHost } from '../core/peerManager'
  import { getRoomId } from '../core/storage'
  import type { PlaybackSnapshot } from '../core/types'
  import PairingOverlay from '../components/PairingOverlay.svelte'
  import TvHudOverlay from '../components/TvHudOverlay.svelte'
  import VisualStage from '../components/VisualStage.svelte'
  import YouTubeCornerWidget from '../components/YouTubeCornerWidget.svelte'

  // --- Timing ---
  const MOUSE_IDLE_MS = 3000
  const LEFT_DOUBLE_PRESS_MS = 400

  // --- Remote key codes (legacy keyCode values used by old TV remotes) ---
  const KEY_BACKSPACE = 8
  const KEY_ENTER = 13
  const KEY_MENU_ALT = 18
  const KEY_MEDIA_PAUSE = 19
  const KEY_ESCAPE = 27
  const KEY_LEFT = 37
  const KEY_UP = 38
  const KEY_RIGHT = 39
  const KEY_DOWN = 40
  const KEY_MENU = 407
  const KEY_INFO = 457
  const KEY_MEDIA_PLAY = 415
  const KEY_MEDIA_NEXT = 417
  const KEY_LG_BACK = 461

  const INITIAL_SNAPSHOT: PlaybackSnapshot = {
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
  }

  interface Toast {
    id: string
    level: string
    message: string
  }

  let audioEl = $state<HTMLAudioElement | null>(null)
  let engine = $state.raw<PlayerEngine | null>(null)
  let snapshot = $state<PlaybackSnapshot>(INITIAL_SNAPSHOT)
  // Store handed to VisualStage; swapped for the engine's store once it exists.
  let playbackSnapshot = $state.raw<Readable<PlaybackSnapshot>>(writable(INITIAL_SNAPSHOT))

  let pairingOpen = $state(false)
  let settingsOpen = $state(false)
  let toasts = $state<Toast[]>([])
  let remotesCount = $state(0)
  let passphraseSet = $state(false)
  let mouseActive = $state(false)

  const roomId = getRoomId()

  // --- Non-reactive plumbing ---
  let host: TvPeerHost | null = null
  let destroyed = false
  let toastSeq = 0
  const toastTimers = new Set<ReturnType<typeof setTimeout>>()
  let pairingAutoHideTimer: ReturnType<typeof setTimeout> | null = null
  let mouseIdleTimer: ReturnType<typeof setTimeout> | null = null
  let lastLeftPressAt = 0

  function pushToast(level: string, message: string): void {
    toastSeq += 1
    const id = 'toast_' + toastSeq
    toasts = [...toasts, { id, level, message }]
    const timer = setTimeout(() => {
      toastTimers.delete(timer)
      toasts = toasts.filter((toast) => toast.id !== id)
    }, TOAST_DURATION_MS)
    toastTimers.add(timer)
  }

  function closeOverlays(): void {
    pairingOpen = false
    settingsOpen = false
  }

  function openPairing(): void {
    settingsOpen = false
    pairingOpen = true
  }

  function openSettings(): void {
    pairingOpen = false
    settingsOpen = true
  }

  function unlock(): void {
    void engine?.unlockAudio()
  }

  /** Auto-hide the QR overlay shortly after a new remote authenticates. */
  function handleRemotesCount(count: number): void {
    const increased = count > remotesCount
    remotesCount = count
    if (!increased || !pairingOpen) return
    if (pairingAutoHideTimer !== null) clearTimeout(pairingAutoHideTimer)
    pairingAutoHideTimer = setTimeout(() => {
      pairingAutoHideTimer = null
      pairingOpen = false
    }, PAIRING_HIDE_AFTER_AUTH_MS)
  }

  function handleResetPassphrase(): void {
    host?.resetPassphrase()
    pushToast('info', 'Passphrase reset. The next remote will set a new one.')
  }

  /** Left = previous track; a second press within the window = seek back 10s. */
  function handleLeft(): void {
    const now = Date.now()
    if (now - lastLeftPressAt <= LEFT_DOUBLE_PRESS_MS) {
      lastLeftPressAt = 0
      const current = engine?.getSnapshot().currentTimeSec ?? 0
      engine?.seek(current - 10)
    } else {
      lastLeftPressAt = now
      engine?.prev()
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    const eng = engine
    if (!eng) return
    const snap = eng.getSnapshot()
    const key = event.key
    const code = event.keyCode

    const isEnter = key === 'Enter' || code === KEY_ENTER
    const isLeft =
      key === 'ArrowLeft' || key === 'MediaTrackPrevious' || code === KEY_LEFT
    const isRight =
      key === 'ArrowRight' ||
      key === 'MediaTrackNext' ||
      code === KEY_RIGHT ||
      code === KEY_MEDIA_NEXT
    const isUp = key === 'ArrowUp' || code === KEY_UP
    const isDown = key === 'ArrowDown' || code === KEY_DOWN
    const isMenu =
      key === 'Menu' || key === 'Info' || code === KEY_MENU || code === KEY_MENU_ALT || code === KEY_INFO
    const isPlayPause =
      key === 'MediaPlayPause' ||
      key === 'MediaPlay' ||
      key === 'MediaPause' ||
      code === KEY_MEDIA_PLAY ||
      code === KEY_MEDIA_PAUSE
    const isBack =
      key === 'Escape' ||
      key === 'Backspace' ||
      code === KEY_ESCAPE ||
      code === KEY_BACKSPACE ||
      code === KEY_LG_BACK

    // The first OK/play press on a locked TV is the user gesture that starts audio.
    if ((isEnter || isPlayPause) && !snap.audioUnlocked) {
      event.preventDefault()
      unlock()
      return
    }

    // While an overlay is open, Up/Menu and Down toggle between them and Back
    // closes everything. Enter is left to the focused control (drawer buttons).
    if (pairingOpen || settingsOpen) {
      if (isBack) {
        event.preventDefault()
        closeOverlays()
      } else if (isUp || isMenu) {
        event.preventDefault()
        if (pairingOpen) pairingOpen = false
        else openPairing()
      } else if (isDown) {
        event.preventDefault()
        if (settingsOpen) settingsOpen = false
        else openSettings()
      }
      return
    }

    if (isEnter || isPlayPause) {
      event.preventDefault()
      eng.toggle()
    } else if (isLeft) {
      event.preventDefault()
      handleLeft()
    } else if (isRight) {
      event.preventDefault()
      eng.next()
    } else if (isUp || isMenu) {
      event.preventDefault()
      openPairing()
    } else if (isDown) {
      event.preventDefault()
      openSettings()
    } else if (isBack) {
      event.preventDefault()
    }
  }

  /** Any click on a locked TV counts as the unlock gesture. */
  function onWindowClick(): void {
    const snap = engine?.getSnapshot()
    if (snap && !snap.audioUnlocked) unlock()
  }

  /** Reveal the bottom-right pairing trigger while the mouse is moving. */
  function onMouseMove(): void {
    mouseActive = true
    if (mouseIdleTimer !== null) clearTimeout(mouseIdleTimer)
    mouseIdleTimer = setTimeout(() => {
      mouseIdleTimer = null
      mouseActive = false
    }, MOUSE_IDLE_MS)
  }

  onMount(() => {
    const audio = audioEl
    if (!audio) return

    const eng = new PlayerEngine(audio)
    engine = eng
    playbackSnapshot = eng.snapshot

    const hst = new TvPeerHost({
      roomId,
      engine: eng,
      onRemotesCount: handleRemotesCount,
      onPassphraseSetChange: (set) => {
        passphraseSet = set
      },
      onToast: (level, message) => pushToast(level, message),
    })
    host = hst

    // Engine warnings are shown locally and mirrored to authenticated remotes.
    eng.setToastHandler((level, message) => {
      pushToast(level, message)
      host?.broadcastToast(level, message)
    })

    const unsubscribe = eng.snapshot.subscribe((next) => {
      snapshot = next
    })

    void (async () => {
      await eng.init()
      if (destroyed) return
      void hst.start()
      passphraseSet = hst.passphraseSet
      remotesCount = hst.remotesCount
    })()

    window.addEventListener('keydown', onKeydown)
    window.addEventListener('click', onWindowClick)
    window.addEventListener('mousemove', onMouseMove)

    return () => {
      destroyed = true
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('click', onWindowClick)
      window.removeEventListener('mousemove', onMouseMove)
      unsubscribe()
      if (pairingAutoHideTimer !== null) clearTimeout(pairingAutoHideTimer)
      if (mouseIdleTimer !== null) clearTimeout(mouseIdleTimer)
      for (const timer of toastTimers) clearTimeout(timer)
      toastTimers.clear()
      hst.stop()
      eng.destroy()
    }
  })
</script>

<VisualStage {playbackSnapshot} audioElement={audioEl} />

<audio class="tv-audio" bind:this={audioEl} preload="auto"></audio>

{#if engine}
  <YouTubeCornerWidget {engine} active={snapshot.isYoutubeActive} />
{/if}

<TvHudOverlay
  {snapshot}
  {settingsOpen}
  {roomId}
  {passphraseSet}
  {toasts}
  onCloseSettings={() => {
    settingsOpen = false
  }}
  onResetPassphrase={handleResetPassphrase}
/>

<PairingOverlay
  open={pairingOpen}
  {roomId}
  {passphraseSet}
  {remotesCount}
  onClose={() => {
    pairingOpen = false
  }}
/>

{#if mouseActive && !pairingOpen}
  <button
    class="tv-trigger"
    type="button"
    aria-label="Show pairing code"
    onclick={openPairing}
  ></button>
{/if}

<style>
  .tv-audio {
    display: none;
  }

  /* Subtle, mouse-only trigger for the QR pairing overlay. */
  .tv-trigger {
    position: fixed;
    right: 1.5vw;
    bottom: 1.5vh;
    z-index: 15;
    width: 12px;
    height: 12px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.22);
    opacity: 0.55;
  }
</style>
