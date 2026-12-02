// ICE server resolution plus a couple of helpers for getting a same-LAN
// connection through a hostile network.
//
// Why this file exists: modern browsers hide the real LAN IP behind a random
// mDNS name in ICE host candidates. On networks that filter multicast (or that
// don't hairpin NAT), two devices on the *same* Wi-Fi therefore cannot reach
// each other directly and need a relay. There is no dependable free/keyless
// public relay left, so we support three ways to add one:
//   1. A relay saved by the user (TURN override).
//   2. A free Metered account (no credit card): app name + API key, from which
//      we fetch a ready-made ICE server array over HTTPS. The Metered API key
//      is credential-scoped and explicitly safe for front-end use.
//   3. A relay compiled into the build (TURN_SERVERS in defaults.ts).

import { ICE_SERVERS, METERED_CONFIG } from '../config/defaults';

const TURN_OVERRIDE_KEY = 'tvam_turn_servers';
const METERED_KEY = 'tvam_metered';

/** Read a user-supplied TURN relay stored as JSON in localStorage, if any. */
export function getTurnOverride(): RTCIceServer[] {
  try {
    const raw = localStorage.getItem(TURN_OVERRIDE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RTCIceServer[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((server) => {
      if (!server || !server.urls) return false;
      return typeof server.urls === 'string' || Array.isArray(server.urls);
    });
  } catch {
    return [];
  }
}

/** Persist (or clear) a user-supplied TURN relay for future connections. */
export function setTurnOverride(servers: RTCIceServer[] | null): void {
  try {
    if (!servers || servers.length === 0) localStorage.removeItem(TURN_OVERRIDE_KEY);
    else localStorage.setItem(TURN_OVERRIDE_KEY, JSON.stringify(servers));
  } catch {
    /* storage unavailable — ignore */
  }
}

// ---------------------------------------------------------------------------
// Metered (free relay, no credit card)
// ---------------------------------------------------------------------------

export interface MeteredConfig {
  /** Metered app name, e.g. "myapp" in https://myapp.metered.live */
  app: string;
  /** Credential-scoped API key — safe to keep in the browser. */
  apiKey: string;
}

/** Read the saved Metered app name + API key, falling back to the build-time default. */
export function getMeteredConfig(): MeteredConfig | null {
  try {
    const raw = localStorage.getItem(METERED_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MeteredConfig;
      if (parsed && typeof parsed.app === 'string' && typeof parsed.apiKey === 'string') {
        if (parsed.app.trim() && parsed.apiKey.trim()) {
          return { app: parsed.app.trim(), apiKey: parsed.apiKey.trim() };
        }
      }
    }
  } catch {
    /* fall through to the build-time default */
  }
  if (METERED_CONFIG && METERED_CONFIG.app.trim() && METERED_CONFIG.apiKey.trim()) {
    return { app: METERED_CONFIG.app.trim(), apiKey: METERED_CONFIG.apiKey.trim() };
  }
  return null;
}

/** Persist (or clear) the Metered app name + API key. */
export function setMeteredConfig(config: MeteredConfig | null): void {
  meteredCache = null;
  try {
    if (!config || !config.app.trim() || !config.apiKey.trim()) localStorage.removeItem(METERED_KEY);
    else localStorage.setItem(METERED_KEY, JSON.stringify({ app: config.app.trim(), apiKey: config.apiKey.trim() }));
  } catch {
    /* storage unavailable — ignore */
  }
}

let meteredCache: { servers: RTCIceServer[]; at: number } | null = null;
const METERED_CACHE_MS = 10 * 60 * 1000;

function isUsableIceServer(server: unknown): server is RTCIceServer {
  const s = server as RTCIceServer | null;
  if (!s || !s.urls) return false;
  return typeof s.urls === 'string' || (Array.isArray(s.urls) && s.urls.length > 0);
}

/**
 * Fetch a ready-to-use ICE server array from Metered's REST API. Returns [] if
 * no config is saved, the network is unavailable, or the response is invalid —
 * callers fall back to plain STUN in that case.
 */
export async function fetchMeteredIceServers(): Promise<RTCIceServer[]> {
  const config = getMeteredConfig();
  if (!config) return [];
  if (meteredCache && Date.now() - meteredCache.at < METERED_CACHE_MS) return meteredCache.servers;

  const url =
    `https://${encodeURIComponent(config.app)}.metered.live/api/v1/turn/credentials` +
    `?apiKey=${encodeURIComponent(config.apiKey)}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return [];
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    const servers = data.filter(isUsableIceServer);
    meteredCache = { servers, at: Date.now() };
    return servers;
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

/** Built-in ICE servers plus any user-supplied TURN override (sync). */
export function loadIceServers(): RTCIceServer[] {
  return [...ICE_SERVERS, ...getTurnOverride()];
}

/** Built-in + override + Metered (if configured) ICE servers. */
export async function resolveIceServers(): Promise<RTCIceServer[]> {
  const metered = await fetchMeteredIceServers();
  return [...ICE_SERVERS, ...getTurnOverride(), ...metered];
}

/**
 * Ask the browser for a throwaway media permission. Chrome only exposes real
 * local IP addresses in ICE host candidates once the page has been granted a
 * media-capture permission; without it, host candidates are hidden behind
 * random mDNS names that some networks cannot resolve, which stalls same-LAN
 * WebRTC. The tracks are stopped immediately — nothing is recorded or sent.
 */
export async function requestLocalNetworkPermission(): Promise<boolean> {
  try {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    return true;
  } catch {
    return false;
  }
}
