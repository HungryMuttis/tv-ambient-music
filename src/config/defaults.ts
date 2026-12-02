// Built-in fallback tracks, limits and constants.

/** Human-readable app name. */
export const APP_NAME = 'TV Ambient Music';

/** Prefix used when generating a fresh TV room ID. */
export const ROOM_ID_PREFIX = 'tv-';

// --- IndexedDB audio storage limits (RAM/disk safety for old TVs) ---
/** Soft storage cap for phone-uploaded audio (300 MB). */
export const MAX_IDB_BYTES = 300 * 1024 * 1024;
/** Maximum number of phone-uploaded tracks kept in IndexedDB. */
export const MAX_IDB_TRACKS = 25;

// --- WebRTC file transfer ---
/** 16 KB chunks avoid DataChannel buffer overflow on older browsers. */
export const FILE_CHUNK_SIZE = 16 * 1024;

// --- Timing ---
/** How often the host broadcasts a full STATE_SYNC while playing. */
export const STATE_SYNC_INTERVAL_MS = 2000;
/** Throttle for persisting currentTimeSec to localStorage. */
export const TIME_SAVE_THROTTLE_MS = 5000;
/** Pairing overlay auto-hide delay. */
export const PAIRING_AUTO_HIDE_MS = 20000;
/** Delay after a successful auth before hiding the pairing overlay. */
export const PAIRING_HIDE_AFTER_AUTH_MS = 2000;
/** Toast auto-dismiss delay. */
export const TOAST_DURATION_MS = 4000;

// --- YouTube corner widget ---
/** YouTube requires a minimum visible player size. */
export const YT_WIDGET_SIZE = 220;

// --- PeerJS / ICE ---
// STUN lets each peer discover its public address. The TV and phone are almost
// always on the same Wi-Fi, so the app prefers a *direct* host/srflx connection:
// `src/core/ice.ts` unlocks the real LAN IPs in those host candidates via a
// one-time media permission (Chrome otherwise hides them behind unresolvable
// mDNS names). A TURN relay is kept purely as a fallback for networks that block
// peer-to-peer traffic — ICE still picks a direct pair whenever one exists, so
// the relay only kicks in when nothing else works.
export const STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

/**
 * Built-in fallback relay (free Metered TURN). TCP/TLS only, because this
 * network blocks TURN over UDP. It is baked in on purpose so the TV never needs
 * relay credentials entered with the remote. Rotate the credential in the
 * Metered dashboard if it ever gets abused; empty this list to disable the
 * fallback entirely (the phone's Diagnostics panel can also add a relay at
 * runtime without a rebuild).
 */
export const TURN_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'turn:eu-central.relay.metered.ca:80?transport=tcp',
      'turns:eu-central.relay.metered.ca:443?transport=tcp',
    ],
    username: 'fb028a5b077a6a20214b57f9',
    credential: 'H2+/F1DJKsYvcqbe',
  },
];

/**
 * Optional free Metered relay fetched at runtime (no credit card). Sign up at
 * metered.ca, then set your app name (e.g. "myapp" in https://myapp.metered.live)
 * and the credential-scoped API key from Dashboard → TURN Server → Credentials.
 * The key is designed to be safe in front-end code. When set here it applies to
 * every device and origin; the phone's Diagnostics panel can also set it per
 * device without a rebuild. A relay is already baked into TURN_SERVERS above, so
 * set this only if you want to use a different Metered account.
 */
export const METERED_CONFIG: { app: string; apiKey: string } | null = null;

/** Full ICE server list passed to every RTCPeerConnection. */
export const ICE_SERVERS: RTCIceServer[] = [...STUN_SERVERS, ...TURN_SERVERS];

/** Reconnect backoff schedule (ms) for the PeerJS signaling socket. */
export const PEER_RECONNECT_BACKOFF_MS = [2000, 5000, 15000, 30000, 60000];
