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

// ---------------------------------------------------------------------------
// Local-network assist: unlock real LAN IPs in ICE host candidates
// ---------------------------------------------------------------------------
//
// On a secure origin Chrome replaces the real local IP address in ICE *host*
// candidates with a random "<uuid>.local" mDNS name. Two devices on the same
// Wi-Fi can then only reach each other if multicast DNS actually crosses the
// network — which many routers, guest networks, band-steered APs and TV
// browsers block. When that happens WebRTC has no usable host candidate and
// falls back to a TURN relay.
//
// Chrome lifts the obfuscation for any page that has been granted a
// media-capture permission. We therefore ask for microphone access, keep the
// (silent, never-transmitted) stream alive only while ICE gathers, and release
// it once the data channel is up. With real host candidates exposed, two
// devices on the same LAN connect directly and no relay is needed.

let assistStream: MediaStream | null = null;
let assistAttempted = false;

/** True while we hold the media permission that keeps real host candidates. */
export function localNetworkAssistActive(): boolean {
  return assistStream !== null;
}

/** True once the user has been asked (granted or denied). */
export function localNetworkAssistAttempted(): boolean {
  return assistAttempted;
}

/**
 * Request (and hold) a throwaway microphone stream so the browser exposes real
 * local IP addresses in ICE host candidates. Returns true when the permission
 * is held. The stream is never sent anywhere and is stopped by
 * releaseLocalNetworkAssist(). Must be called from a user gesture on Safari.
 */
export async function acquireLocalNetworkAssist(): Promise<boolean> {
  if (assistStream) return true;
  if (!navigator.mediaDevices?.getUserMedia) return false;
  assistAttempted = true;
  try {
    assistStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    return true;
  } catch {
    return false;
  }
}

/** Stop the assist stream once ICE has finished / the peer is gone. */
export function releaseLocalNetworkAssist(): void {
  if (!assistStream) return;
  try {
    assistStream.getTracks().forEach((track) => track.stop());
  } catch {
    /* ignore */
  }
  assistStream = null;
}
