<script lang="ts">
  // The YouTube IFrame player lives in this widget. It stays mounted at all times
  // so the iframe container survives track switches, but collapses while regular
  // <audio> tracks are playing so the full-screen VisualStage is unobstructed.
  import { onMount } from 'svelte'
  import { YT_WIDGET_SIZE } from '../config/defaults'
  import type { PlayerEngine } from '../core/playerEngine'

  interface Props {
    engine: PlayerEngine
    /** True while a YouTube video or playlist is the active track. */
    active: boolean
  }

  let { engine, active }: Props = $props()

  let container = $state<HTMLDivElement | null>(null)

  onMount(() => {
    // Hand the empty container to the engine; the YT API replaces it with an iframe.
    if (container) engine.attachYouTubeContainer(container)
  })
</script>

<div
  class="yt-widget"
  class:yt-widget--active={active}
  aria-hidden="true"
  style="width: {YT_WIDGET_SIZE}px; height: {YT_WIDGET_SIZE}px;"
>
  <div class="yt-widget__frame" bind:this={container}></div>
</div>

<style>
  .yt-widget {
    position: fixed;
    right: 4vw;
    bottom: 4vh;
    z-index: 5;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background-color: #000;
    box-shadow: 0 10px 34px rgba(0, 0, 0, 0.55);
    /* Let clicks reach the stage's unlock/gesture layer; the iframe stays visible. */
    pointer-events: none;
  }

  /* Collapsed entirely while non-YouTube tracks play. */
  .yt-widget:not(.yt-widget--active) {
    display: none;
  }

  .yt-widget__frame {
    width: 100%;
    height: 100%;
  }

  /* The iframe is injected by YouTube at runtime, so it is not in this markup. */
  .yt-widget :global(iframe) {
    display: block;
    width: 100%;
    height: 100%;
    border: 0;
  }
</style>
