<script lang="ts">
  import { onMount } from 'svelte'
  import TvView from './views/TvView.svelte'
  import RemoteView from './views/RemoteView.svelte'

  type Route = 'tv' | 'remote'

  let route = $state<Route>('tv')

  function parseRoute(): void {
    const hash = window.location.hash || '#/'
    route = hash.indexOf('#/remote') === 0 ? 'remote' : 'tv'
  }

  onMount(() => {
    parseRoute()
    window.addEventListener('hashchange', parseRoute)
    return () => window.removeEventListener('hashchange', parseRoute)
  })
</script>

{#if route === 'remote'}
  <RemoteView />
{:else}
  <TvView />
{/if}
