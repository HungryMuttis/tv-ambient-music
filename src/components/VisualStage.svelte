<script lang="ts">
  // Decorative, non-interactive backdrop for the TV. It subscribes to the player
  // store so richer visuals can be dropped in later without changing this API.
  import type { Readable } from 'svelte/store'
  import type { PlaybackSnapshot } from '../core/types'

  interface Props {
    /** Live playback store from the engine. */
    playbackSnapshot: Readable<PlaybackSnapshot>
    /**
     * The shared <audio> element. Reserved for future analyser-driven visuals —
     * accepted now so the public prop contract stays stable.
     */
    audioElement?: HTMLAudioElement | null
  }

  let { playbackSnapshot }: Props = $props()

  const title = $derived($playbackSnapshot.currentItem?.title ?? '')
</script>

<div class="stage" aria-hidden="true">
  <div class="stage__pulse"></div>
  <div class="stage__pulse stage__pulse--slow"></div>
  {#if title}
    <div class="stage__title">{title}</div>
  {/if}
</div>

<style>
  .stage {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    z-index: 0;
    pointer-events: none;
    background-color: #05060a;
    background-image:
      radial-gradient(circle at 28% 24%, #121727 0%, rgba(5, 6, 10, 0) 62%),
      radial-gradient(circle at 78% 82%, #141021 0%, rgba(5, 6, 10, 0) 58%),
      linear-gradient(160deg, #05060a 0%, #080b13 100%);
  }

  /* Two offset glows give a slow, ambient breathing pulse. */
  .stage__pulse {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 62vmin;
    height: 62vmin;
    margin-top: -31vmin;
    margin-left: -31vmin;
    border-radius: 50%;
    background: radial-gradient(circle, rgba(110, 168, 254, 0.16) 0%, rgba(110, 168, 254, 0) 70%);
    animation: stage-pulse 9s ease-in-out infinite;
  }

  .stage__pulse--slow {
    background: radial-gradient(circle, rgba(155, 140, 255, 0.14) 0%, rgba(155, 140, 255, 0) 70%);
    animation-duration: 14s;
    animation-delay: -5s;
  }

  .stage__title {
    position: absolute;
    left: var(--safe-x);
    bottom: var(--safe-y);
    max-width: 55vw;
    overflow: hidden;
    color: var(--fg-muted);
    font-size: 13px;
    letter-spacing: 0.04em;
    white-space: nowrap;
    text-overflow: ellipsis;
    opacity: 0.45;
  }

  @keyframes stage-pulse {
    0%,
    100% {
      opacity: 0.45;
      transform: scale(0.92);
    }
    50% {
      opacity: 1;
      transform: scale(1.12);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .stage__pulse {
      animation: none;
      opacity: 0.55;
      transform: none;
    }
  }
</style>
