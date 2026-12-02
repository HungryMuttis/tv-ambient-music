<script lang="ts">
  // Always-on TV HUD: unlock prompt, auto-hiding now-playing panel, the settings
  // drawer and transient toasts. Purely presentational — TvView owns the state.
  import type { PlaybackSnapshot, QueueItem } from '../core/types'
  import { connectionInfo, diagLog, diagLogStore } from '../core/diagnostics'
  import { acquireLocalNetworkAssist, localNetworkAssistActive } from '../core/ice'

  interface Toast {
    id: string
    level: string
    message: string
  }

  interface Props {
    snapshot: PlaybackSnapshot
    settingsOpen: boolean
    roomId: string
    passphraseSet: boolean
    onCloseSettings: () => void
    onResetPassphrase: () => void
    toasts: Toast[]
  }

  let {
    snapshot,
    settingsOpen,
    roomId,
    passphraseSet,
    onCloseSettings,
    onResetPassphrase,
    toasts,
  }: Props = $props()

  /** How long the now-playing panel lingers after a track/state change. */
  const TRACK_INFO_VISIBLE_MS = 5000

  let trackInfoVisible = $state(false)
  let assistActive = $state(localNetworkAssistActive())
  let assistBusy = $state(false)
  let confirmingReset = $state(false)
  let resetButton = $state<HTMLButtonElement | null>(null)
  let confirmButton = $state<HTMLButtonElement | null>(null)

  // Derived from stable fields only: per-second time updates must not keep the
  // panel awake, so the effect below never reads `snapshot` directly.
  const trackId = $derived(snapshot.currentItem?.id ?? '')
  const isPlaying = $derived(snapshot.isPlaying)
  const currentItem = $derived(snapshot.currentItem)
  const isYoutube = $derived(
    currentItem?.source === 'youtube_video' || currentItem?.source === 'youtube_playlist',
  )
  const sourceLabel = $derived(sourceBadge(currentItem))
  const progressLabel = $derived(
    formatTime(snapshot.currentTimeSec) + ' / ' + formatTime(snapshot.durationSec),
  )
  const progressPercent = $derived(
    snapshot.durationSec > 0
      ? Math.min(100, (snapshot.currentTimeSec / snapshot.durationSec) * 100)
      : 0,
  )

  $effect(() => {
    void trackId // re-show on every track change
    const playing = isPlaying
    trackInfoVisible = true
    if (!playing) return // stay visible while paused
    const timer = setTimeout(() => {
      trackInfoVisible = false
    }, TRACK_INFO_VISIBLE_MS)
    return () => clearTimeout(timer)
  })

  // Keep a TV remote's OK/Enter useful: focus the primary action when the drawer
  // opens or the confirm step appears.
  $effect(() => {
    if (!settingsOpen) return
    const target = confirmingReset ? confirmButton : resetButton
    target?.focus()
  })

  function sourceBadge(item: QueueItem | null): string {
    if (!item) return ''
    return item.source === 'youtube_video' || item.source === 'youtube_playlist'
      ? 'YouTube'
      : 'File'
  }

  function formatTime(sec: number): string {
    const total = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0
    const minutes = Math.floor(total / 60)
    const seconds = total % 60
    return minutes + ':' + (seconds < 10 ? '0' : '') + seconds
  }

  function confirmReset(): void {
    confirmingReset = false
    onResetPassphrase()
  }

  /** Ask for the throwaway mic permission that exposes real LAN IPs on this TV. */
  async function enableDirect(): Promise<void> {
    assistBusy = true
    const ok = await acquireLocalNetworkAssist()
    assistBusy = false
    assistActive = localNetworkAssistActive()
    diagLog('host', `local-network assist ${ok ? 'granted (real host candidates)' : 'denied/unavailable'}`)
  }
</script>

<div class="hud">
  {#if !snapshot.audioUnlocked}
    <div class="hud__unlock">
      <div class="hud__unlock-title">TV Ambient Music</div>
      <div class="hud__unlock-text">Press OK / Enter (or Click) to Start Audio</div>
    </div>
  {/if}

  {#if snapshot.audioUnlocked && currentItem}
    <div class="hud__track" class:hud__track--visible={trackInfoVisible}>
      <div class="hud__track-head">
        <span class="hud__badge" class:hud__badge--yt={isYoutube}>{sourceLabel}</span>
        <span class="hud__track-title">{currentItem.title}</span>
      </div>
      <div class="hud__progress">
        <div class="hud__progress-fill" style="width: {progressPercent}%"></div>
      </div>
      <div class="hud__times">{progressLabel}</div>
    </div>
  {/if}

  {#if settingsOpen}
    <div class="hud__drawer" role="dialog" aria-modal="true" aria-label="TV settings">
      <div class="hud__drawer-head">
        <h2 class="hud__drawer-title">TV Settings</h2>
        <button class="hud__btn" type="button" onclick={onCloseSettings}>Close</button>
      </div>

      <div class="hud__row">
        <span class="hud__label">Room ID</span>
        <span class="hud__value">{roomId}</span>
      </div>

      <div class="hud__row">
        <span class="hud__label">Passphrase</span>
        <span class="hud__value">
          {passphraseSet ? 'Protected by passphrase' : 'Passphrase not set yet'}
        </span>
      </div>

      <p class="hud__note">
        Resetting the passphrase disconnects every remote. The next remote that connects will be
        asked to set a new passphrase.
      </p>

      <div class="hud__diag">
        <div class="hud__diag-head">Connection</div>
        <div class="hud__diag-grid">
          <span>Signaling</span><span>{$connectionInfo.signaling}</span>
          <span>Data</span><span>{$connectionInfo.data}</span>
          <span>ICE</span><span>{$connectionInfo.iceConnection} / gather {$connectionInfo.iceGathering}</span>
          <span>Candidates</span><span>{$connectionInfo.candidates}</span>
          <span>Direct assist</span><span>{assistActive ? 'on — real LAN IPs' : 'off — mDNS names only'}</span>
          <span>Last error</span><span>{$connectionInfo.lastError || '—'}</span>
        </div>
        <button class="hud__btn" type="button" onclick={enableDirect} disabled={assistBusy}>
          {assistBusy ? 'Requesting…' : assistActive ? 'Direct connection enabled' : 'Enable direct connection'}
        </button>
        <ol class="hud__diag-log">
          {#each [...$diagLogStore].slice(-8).reverse() as entry, i (i)}
            <li><span class="hud__diag-scope">[{entry.scope}]</span> {entry.message}</li>
          {/each}
        </ol>
      </div>

      {#if confirmingReset}
        <p class="hud__confirm">Disconnect all remotes and reset the passphrase?</p>
        <div class="hud__actions">
          <button
            class="hud__btn hud__btn--danger"
            type="button"
            bind:this={confirmButton}
            onclick={confirmReset}
          >
            Yes, reset
          </button>
          <button class="hud__btn" type="button" onclick={() => (confirmingReset = false)}>
            Cancel
          </button>
        </div>
      {:else}
        <div class="hud__actions">
          <button
            class="hud__btn hud__btn--danger"
            type="button"
            bind:this={resetButton}
            onclick={() => (confirmingReset = true)}
          >
            Reset passphrase
          </button>
        </div>
      {/if}
    </div>
  {/if}

  {#if toasts.length > 0}
    <div class="hud__toasts">
      {#each toasts as toast (toast.id)}
        <div
          class="hud__toast"
          class:hud__toast--info={toast.level === 'info'}
          class:hud__toast--warn={toast.level === 'warn'}
          class:hud__toast--error={toast.level === 'error'}
          role="status"
        >
          {toast.message}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .hud {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    z-index: 10;
    /* The HUD never blocks the stage; interactive panels re-enable this below. */
    pointer-events: none;
  }

  /* --- Unlock prompt --- */
  .hud__unlock {
    position: absolute;
    top: 0;
    left: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    padding: 4vh 4vw;
    text-align: center;
  }

  .hud__unlock-title {
    margin-bottom: 12px;
    color: var(--fg-muted);
    font-size: 15px;
    letter-spacing: 0.16em;
    text-transform: uppercase;
  }

  .hud__unlock-text {
    color: var(--fg);
    font-size: 26px;
    font-weight: 600;
  }

  /* --- Auto-hiding now-playing panel --- */
  .hud__track {
    position: absolute;
    top: var(--safe-y);
    left: var(--safe-x);
    width: 320px;
    max-width: 60vw;
    padding: 14px 16px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: rgba(13, 16, 23, 0.9);
    opacity: 0;
    transform: translateY(-8px);
    transition: opacity 0.5s ease, transform 0.5s ease;
  }

  .hud__track--visible {
    opacity: 1;
    transform: translateY(0);
  }

  .hud__track-head {
    display: flex;
    align-items: center;
    margin-bottom: 10px;
  }

  .hud__badge {
    flex: none;
    margin-right: 10px;
    padding: 3px 9px;
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--fg-muted);
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .hud__badge--yt {
    border-color: rgba(255, 107, 107, 0.5);
    color: var(--danger);
  }

  .hud__track-title {
    overflow: hidden;
    color: var(--fg);
    font-size: 15px;
    font-weight: 600;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .hud__progress {
    overflow: hidden;
    height: 4px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.12);
  }

  .hud__progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--accent);
  }

  .hud__times {
    margin-top: 6px;
    color: var(--fg-muted);
    font-size: 12px;
  }

  /* --- Settings drawer --- */
  .hud__drawer {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 100%;
    max-width: 420px;
    padding: 24px;
    transform: translate(-50%, -50%);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-elev);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
    pointer-events: auto;
  }

  .hud__drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 18px;
  }

  .hud__drawer-title {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
  }

  .hud__row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .hud__label {
    color: var(--fg-muted);
    font-size: 14px;
  }

  .hud__value {
    color: var(--fg);
    font-size: 14px;
    font-weight: 600;
    text-align: right;
  }

  .hud__note {
    margin: 14px 0 18px;
    color: var(--fg-muted);
    font-size: 13px;
    line-height: 1.5;
  }

  .hud__confirm {
    margin: 0 0 14px;
    color: var(--warn);
    font-size: 14px;
  }

  .hud__actions {
    display: flex;
    justify-content: flex-end;
  }

  .hud__btn {
    min-width: 120px;
    margin-left: 10px;
    padding: 11px 18px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg-elev-2);
    color: var(--fg);
    font-size: 14px;
  }

  .hud__btn--danger {
    border-color: rgba(255, 107, 107, 0.5);
    color: var(--danger);
  }

  /* --- Diagnostics --- */
  .hud__diag {
    margin: 0 0 18px;
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg);
  }

  .hud__diag-head {
    margin-bottom: 8px;
    color: var(--fg-muted);
    font-size: 12px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }

  .hud__diag-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    word-break: break-word;
  }

  .hud__diag-grid span:nth-child(odd) {
    color: var(--fg-muted);
  }

  .hud__diag-log {
    margin: 10px 0 0;
    padding: 8px 8px 8px 24px;
    max-height: 140px;
    overflow: auto;
    border-radius: 8px;
    background: var(--bg-elev);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    line-height: 1.5;
  }

  .hud__diag-scope {
    color: var(--accent);
  }

  /* --- Toasts --- */
  .hud__toasts {
    position: absolute;
    top: var(--safe-y);
    right: var(--safe-x);
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    max-width: 46vw;
  }

  .hud__toast {
    margin-bottom: 10px;
    padding: 12px 16px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: rgba(21, 26, 36, 0.95);
    color: var(--fg);
    font-size: 14px;
    line-height: 1.4;
  }

  .hud__toast--info {
    border-color: rgba(110, 168, 254, 0.5);
  }

  .hud__toast--warn {
    border-color: rgba(255, 200, 97, 0.6);
    color: var(--warn);
  }

  .hud__toast--error {
    border-color: rgba(255, 107, 107, 0.6);
    color: var(--danger);
  }
</style>
