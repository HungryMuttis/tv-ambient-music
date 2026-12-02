<script lang="ts">
  import { PAIRING_AUTO_HIDE_MS } from '../config/defaults'

  // `qrcode` ships without type declarations; suppress the missing-types error and
  // describe only the tiny surface we rely on.
  // @ts-expect-error - untyped CommonJS module
  import QRCodeModule from 'qrcode'

  interface QRCodeLib {
    toCanvas(
      canvas: HTMLCanvasElement,
      text: string,
      options?: { margin?: number; width?: number },
    ): Promise<unknown>
  }
  const QRCode = QRCodeModule as QRCodeLib

  interface Props {
    open: boolean
    roomId: string
    passphraseSet: boolean
    remotesCount: number
    onClose: () => void
  }

  let { open, roomId, passphraseSet, remotesCount, onClose }: Props = $props()

  let canvas = $state<HTMLCanvasElement | null>(null)
  let closeButton = $state<HTMLButtonElement | null>(null)

  const remoteUrl = $derived(buildRemoteUrl(roomId))

  function buildRemoteUrl(id: string): string {
    const suffix = '#/remote?room=' + encodeURIComponent(id)
    // Guarded so the module can also be evaluated outside a browser.
    if (typeof location === 'undefined') return suffix
    return location.origin + location.pathname + suffix
  }

  // Auto-hide a fixed time after opening.
  $effect(() => {
    if (!open) return
    const timer = setTimeout(() => onClose(), PAIRING_AUTO_HIDE_MS)
    return () => clearTimeout(timer)
  })

  // (Re)draw the QR whenever the overlay opens or the URL changes.
  $effect(() => {
    if (!open || !canvas) return
    void QRCode.toCanvas(canvas, remoteUrl, { margin: 1, width: 240 }).catch(() => undefined)
  })

  // Focus the Close button so a TV remote's OK/Enter can dismiss the overlay.
  $effect(() => {
    if (open) closeButton?.focus()
  })
</script>

{#if open}
  <div class="pairing" role="dialog" aria-modal="true" aria-label="Pair a remote">
    <div class="pairing__card">
      <h2 class="pairing__title">Pair your phone</h2>
      <p class="pairing__hint">Scan the QR code or open the link on your phone (same Wi‑Fi as this TV).</p>
      <canvas class="pairing__qr" bind:this={canvas}></canvas>
      <p class="pairing__url">{remoteUrl}</p>
      <p class="pairing__room">
        Room ID: <span class="pairing__id">{roomId}</span>
      </p>
      <p class="pairing__status" class:pairing__status--set={passphraseSet}>
        {passphraseSet ? 'Protected by passphrase' : 'Passphrase not set yet'}
      </p>
      <p class="pairing__remotes">
        {remotesCount === 1 ? '1 remote connected' : `${remotesCount} remotes connected`}
      </p>
      <button class="pairing__close" type="button" bind:this={closeButton} onclick={onClose}>
        Close
      </button>
    </div>
  </div>
{/if}

<style>
  .pairing {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 4vh 4vw;
    background: rgba(3, 4, 8, 0.82);
  }

  .pairing__card {
    width: 100%;
    max-width: 420px;
    max-height: 92vh;
    overflow: auto;
    padding: 28px;
    text-align: center;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg-elev);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
  }

  .pairing__title {
    margin: 0 0 8px;
    font-size: 22px;
    font-weight: 600;
  }

  .pairing__hint {
    margin: 0 0 18px;
    color: var(--fg-muted);
    font-size: 14px;
  }

  .pairing__qr {
    display: block;
    /* The qrcode renderer sets inline width/height in px; keep the box square and
       let padding sit outside the bitmap so it is never stretched. */
    box-sizing: content-box;
    margin: 0 auto 14px;
    padding: 10px;
    border-radius: 10px;
    background: #fff;
  }

  .pairing__url {
    margin: 0 0 10px;
    color: var(--fg-muted);
    font-size: 12px;
    line-height: 1.4;
    word-break: break-all;
  }

  .pairing__room {
    margin: 0 0 6px;
    color: var(--fg-muted);
    font-size: 14px;
  }

  .pairing__id {
    color: var(--fg);
    font-weight: 600;
    letter-spacing: 0.06em;
  }

  .pairing__status,
  .pairing__remotes {
    margin: 0 0 6px;
    font-size: 14px;
  }

  .pairing__status {
    color: var(--warn);
  }

  .pairing__status--set {
    color: var(--ok);
  }

  .pairing__remotes {
    margin-bottom: 20px;
    color: var(--fg-muted);
  }

  .pairing__close {
    min-width: 140px;
    padding: 12px 22px;
    border: 1px solid var(--border);
    border-radius: 10px;
    background: var(--bg-elev-2);
    color: var(--fg);
    font-size: 15px;
  }
</style>
