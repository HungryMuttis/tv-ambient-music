# Technical Specification: Static TV Ambient Music & Visual Stage (Svelte + Vite)

*Target for implementing AI: Build a 100% client-side, zero-backend Svelte + Vite web application deployable to GitHub Pages (`github.io`). Leave visual artwork decoupled inside a designated stage component (`VisualStage.svelte`) to be customized later.*

---

## 1. Tech Stack & Old-TV Compatibility Requirements

Because the target device may be an older Smart TV browser (e.g., older LG webOS or Android TV Chromium), compatibility and low memory usage are strict requirements:

* **Framework:** Svelte (4 or 5) + Vite (TypeScript recommended).
* **Legacy Browser Support:** Use `@vitejs/plugin-legacy` in `vite.config.ts` targeting `['chrome >= 58', 'defaults', 'not dead']` so modern JS syntax (optional chaining, async/await, etc.) is transpiled and polyfilled for older TV engines.
* **GitHub Pages Routing & Paths:**
  * Set `base: './'` in `vite.config.ts` so assets resolve properly under `https://<user>.github.io/<repo>/`.
  * Use **hash-based routing** (`#/` for TV Mode, `#/remote` for Remote Mode) so direct refreshes never return a 404 on GitHub Pages.
* **Dependencies (All Free / Client-Side):**
  * `peerjs` — WebRTC P2P data channels via PeerJS free signaling.
  * `qrcode` — Client-side QR rendering onto `<canvas>`.
  * Lightweight IndexedDB wrapper (e.g., `idb-keyval` or raw `indexedDB` helper) — Persist uploaded audio files without filling JS heap memory.
* **Forbidden APIs without Fallbacks:**
  * Do **not** call `crypto.randomUUID()` directly (missing on older browsers); write a tiny `generateId()` helper.
  * Do **not** assume `navigator.wakeLock` exists; feature-detect it and include a silent H.264 `<video>` loop fallback.
  * Supported media formats for built-in/uploaded files: `.mp3`, `.m4a` (AAC). Do not rely on `.ogg` or `.opus`.

---

## 2. Project Directory Structure

```text
src/
├── App.svelte                   # Hash router (#/ -> TVView, #/remote -> RemoteView)
├── config/
│   └── defaults.ts              # Built-in fallback tracks manifest, limits, constants
├── core/
│   ├── types.ts                 # Shared interfaces (QueueItem, PlayerState, PeerMessage)
│   ├── storage.ts               # localStorage state persistence + IndexedDB audio Blob store
│   ├── hash.ts                  # Pure-JS SHA-256 / fallback passphrase hashing helper
│   ├── youtubeParser.ts         # Extract videoId / playlistId from YT & YT Music URLs
│   ├── playerEngine.ts          # Unified controller managing <audio> + YouTube IFrame API
│   └── peerManager.ts           # Host (TV) & Client (Remote) WebRTC logic, auth, chunking
├── components/
│   ├── VisualStage.svelte       # PLACEHOLDER for future visuals (receives reactive player state)
│   ├── YouTubeCornerWidget.svelte # 200x200px styled widget, mounted/visible ONLY for YT tracks
│   ├── PairingOverlay.svelte    # Hidden-by-default QR + Room URL overlay on TV
│   └── TvHudOverlay.svelte      # Auto-hiding track info, unlock-audio prompt, & settings modal
├── views/
│   ├── TvView.svelte            # TV Mode root view
│   └── RemoteView.svelte        # Mobile Remote Mode root view
└── public/
    ├── audio/                   # Default built-in .mp3 / .m4a tracks
    └── keepalive.mp4            # Tiny (e.g., 16x16px, 2s) muted H.264 MP4 loop to prevent TV sleep
```

---

## 3. Data Models (`src/core/types.ts`)

```typescript
export type TrackSource = 'builtin' | 'indexeddb' | 'youtube_video' | 'youtube_playlist';

export interface QueueItem {
  id: string;                 // Unique item ID in queue
  title: string;              // Display title (filename, metadata, or YT ID/label)
  source: TrackSource;
  urlOrId: string;            // Relative path ('./audio/x.mp3'), IndexedDB key, or YT video/playlist ID
  durationSec?: number;       // Optional duration
  addedBy?: string;           // Remote nickname or 'builtin'
  addedAt: number;
}

export type LoopMode = 'none' | 'queue' | 'one';

export interface PersistedQueueState {
  queue: QueueItem[];
  currentIndex: number;
  currentTimeSec: number;
  loopMode: LoopMode;
  shuffle: boolean;
}

export interface PlaybackSnapshot {
  isPlaying: boolean;
  audioUnlocked: boolean;     // True after user clicks/presses OK once on TV
  currentItem: QueueItem | null;
  currentIndex: number;
  currentTimeSec: number;
  durationSec: number;
  queue: QueueItem[];
  loopMode: LoopMode;
  shuffle: boolean;
  connectedRemotesCount: number;
  isYoutubeActive: boolean;
}
```

---

## 4. Storage & Memory Management (`src/core/storage.ts`)

### A. `localStorage` Keys
* `tv_room_id`: Persistent unique room ID generated once on first TV boot (e.g., `tv-a8f3k92b`). Allows bookmarked remotes to reconnect without re-scanning QR codes.
* `tv_passphrase_hash`: Hashed passphrase (`null` until the first connected remote sets it).
* `tv_queue_state`: Serialized `PersistedQueueState`. Saved immediately on any queue/index/mode change, and throttled every **5 seconds** for `currentTimeSec`.
* `remote_saved_passphrase_<roomId>`: Stored on the phone's `localStorage` so the user doesn't have to re-type the password every visit.

### B. `IndexedDB` for Phone-Uploaded Audio Files
* Database: `tv_media_db`, Object Store: `audio_blobs` (key: `trackId`, value: `{ blob: Blob, mimeType: string, size: number, createdAt: number }`).
* **RAM Safety Rule for Old TVs:**
  * Never convert all IndexedDB blobs into `URL.createObjectURL()` at once.
  * Only create an Object URL when a `source === 'indexeddb'` track becomes active, and **strictly call `URL.revokeObjectURL(prevUrl)`** when switching away from it.
  * Enforce a configurable soft storage cap (e.g., **300 MB** or 25 tracks max in IndexedDB). If exceeded, evict the oldest unqueued/played entries, or reject new uploads with an error message sent back to the Remote.
  * If a restored queue references an IndexedDB track whose blob is missing, skip it gracefully and advance to the next valid track.

---

## 5. Unified Playback Engine (`src/core/playerEngine.ts`)

### A. Startup & Autoplay Unlock
* Browsers block unmuted sound until a user gesture occurs on the TV page.
* On mount, `audioUnlocked = false`.
* Display a clean, centered prompt on `TvView`: *"Press OK / Enter (or Click) to Start Audio"*.
* On the first `click` or `keydown` (`Enter` / `Space` / `OK`):
  1. Set `audioUnlocked = true`.
  2. Attempt `document.documentElement.requestFullscreen()` (catch silently if unsupported).
  3. Trigger `navigator.wakeLock?.request('screen')` (catch silently) **and** start looping `./keepalive.mp4` (`muted autoplay loop playsinline`) in a `1px × 1px` opacity-0 `<video>` element to prevent older TV screensavers from activating.
  4. Resume playback from the restored `PersistedQueueState` (`currentIndex`, `currentTimeSec`). If the restored queue is empty, populate it from `defaults.ts` (built-in playlist).

### B. Dual Backend Switching (`<audio>` vs. YouTube IFrame API)
`PlayerEngine` exposes unified methods: `play()`, `pause()`, `seek(sec)`, `next()`, `prev()`, `playIndex(i)`.

1. **When `source` is `'builtin'` or `'indexeddb'`:**
   * Hide/pause the YouTube player (`ytPlayer.stopVideo()`). Set `isYoutubeActive = false`.
   * Load the file URL (or IndexedDB ObjectURL) into a single reused `<audio>` element.
   * Seek to saved `currentTimeSec` on initial restore, then play.
   * On `ended`: advance via queue rules.
2. **When `source` is `'youtube_video'` or `'youtube_playlist'`:**
   * Pause the `<audio>` element and clear its `src`. Set `isYoutubeActive = true` (which reveals `YouTubeCornerWidget.svelte`).
   * Lazy-load `https://www.youtube.com/iframe_api` if not already loaded.
   * For `youtube_video`: call `ytPlayer.loadVideoById({ videoId, startSeconds })`.
   * For `youtube_playlist`: call `ytPlayer.loadPlaylist({ list: playlistId, listType: 'playlist', index: 0, startSeconds })` so hour-long playlists play through automatically inside the YT player.
   * Listen to `onStateChange`: when `YT.PlayerState.ENDED` fires, advance to the next item in the app's queue.
   * Listen to `onError` (e.g., Error 101/150 embed disabled or network drop): notify connected remotes (`TOAST_WARNING`), wait 2 seconds, and auto-skip to the next item in the queue so playback never stalls.

### C. "No Babysitting" Queue Logic
* When the last track in `queue` ends:
  * If `loopMode === 'one'`: replay current track.
  * If `loopMode === 'queue'`: wrap to index `0` (or pick random index if `shuffle === true`).
  * If `loopMode === 'none'`: automatically append/reset to the built-in fallback tracks from `defaults.ts` and loop them so silence never happens unexpectedly (unless explicitly paused by the user).

---

## 6. WebRTC Multi-Remote & Security Protocol (`src/core/peerManager.ts`)

### A. Network Topology & Resilience
* **Host (TV):** Initializes `new Peer(tvRoomId)` using PeerJS default cloud signaling + Google STUN servers (`stun:stun.l.google.com:19302`).
* **Multiple Remotes:** TV stores `connections: Map<string, { conn: DataConnection, authenticated: boolean, name: string }>`.
* **Disconnect Resilience (Critical):**
  * When any remote closes or errors (`conn.on('close')` / `conn.on('error')`), remove it from `connections` silently. **Never** pause, reset, or disturb playback.
  * If the PeerJS signaling socket disconnects (`peer.on('disconnected')`), keep existing P2P connections and audio running, and attempt `peer.reconnect()` with exponential backoff (2s, 5s, 15s, max 60s).

### B. Passphrase Setup & Authentication Flow
1. Remote connects to `tvRoomId`. Until authenticated, TV **ignores** all control/queue commands from that connection.
2. TV immediately checks `localStorage.getItem('tv_passphrase_hash')`:
   * **Case 1 — No passphrase set yet (`null`):**
     * TV sends `{ type: 'AUTH_CHALLENGE', mode: 'SETUP_REQUIRED' }`.
     * The **first** remote to submit `{ type: 'AUTH_SET', passphraseHash, nickname }` sets `tv_passphrase_hash` in TV `localStorage` (guarded by an in-memory lock so two simultaneous phones can't race), marks that remote authenticated, and broadcasts `{ type: 'AUTH_CHALLENGE', mode: 'LOGIN_REQUIRED' }` to any other pending unauthenticated remotes.
   * **Case 2 — Passphrase already set:**
     * TV sends `{ type: 'AUTH_CHALLENGE', mode: 'LOGIN_REQUIRED' }`.
     * Remote auto-submits its saved hash from `localStorage` (if present) or prompts the user to enter the passphrase.
     * On match: TV marks remote `authenticated = true` and sends full `STATE_SYNC`.
     * On mismatch: TV sends `{ type: 'AUTH_FAILED', reason: 'Invalid passphrase' }` and applies a 1-second rate-limit delay before accepting another attempt.
3. **TV-Side Passphrase Reset:** Pressing a reset option inside the TV Settings menu (accessible via TV remote) clears `tv_passphrase_hash`, disconnects all remotes, and lets the next remote set a new passphrase.

### C. Message Protocol (`PeerMessage` Union)
* **Host -> Remotes:**
  * `AUTH_CHALLENGE` (`SETUP_REQUIRED` | `LOGIN_REQUIRED`)
  * `AUTH_OK` / `AUTH_FAILED`
  * `STATE_SYNC` (Full `PlaybackSnapshot`, sent on auth, every state mutation, and every 2s while playing)
  * `FILE_ACK` (`{ transferId, status: 'received' | 'error', message? }`)
  * `TOAST` (`{ level: 'info' | 'warn' | 'error', message }`)
* **Remote -> Host:**
  * `AUTH_SET` / `AUTH_LOGIN` (`{ passphraseHash, nickname }`)
  * `CMD_PLAY`, `CMD_PAUSE`, `CMD_NEXT`, `CMD_PREV`, `CMD_SEEK` (`{ timeSec }`), `CMD_PLAY_INDEX` (`{ index }`)
  * `CMD_SET_LOOP` (`{ loopMode }`), `CMD_SET_SHUFFLE` (`{ shuffle }`)
  * `QUEUE_ADD` (`{ item }`), `QUEUE_REMOVE` (`{ id }`), `QUEUE_REORDER` (`{ fromIndex, toIndex }`), `QUEUE_CLEAR`
  * `FILE_TRANSFER_START` (`{ transferId, name, mimeType, totalSize, totalChunks }`)
  * `FILE_TRANSFER_CHUNK` (`{ transferId, chunkIndex, data: ArrayBuffer }`) — *Chunk size: 16 KB (16,384 bytes) to avoid WebRTC DataChannel buffer overflow on older browsers.*
  * `FILE_TRANSFER_END` (`{ transferId }`)

---

## 7. TV Mode UX & Remote Keybinds (`TvView.svelte`)

### A. Hidden QR Pairing & Auto-Hide Rules
* `PairingOverlay.svelte` is **hidden (`display: none`) by default**.
* **How to reveal it:**
  * Press `Up`, `Menu`, or `Info` on the TV remote (or click a subtle, low-opacity `12px` trigger icon in the bottom-right corner that only appears on mouse movement).
  * Shows: QR code pointing to `https://<host><basePath>#/remote?room=<tvRoomId>`, the short Room ID text, and current Passphrase status (`"Passphrase not set yet"` or `"Protected by passphrase"`).
* **Auto-Hide:** Automatically hides **20 seconds** after opening, or **2 seconds** after a new remote successfully authenticates.

### B. Legacy TV Remote Navigation (`keydown`)
Support both modern `e.key` and legacy `e.keyCode` on `window`:
* `Enter` / `OK` (`13`): Unlock audio (if locked), or toggle Play/Pause (when overlay closed).
* `ArrowLeft` (`37`) / `MediaTrackPrevious`: Previous track (or seek -10s on long/double press).
* `ArrowRight` (`39`) / `MediaTrackNext` (`417`): Next track.
* `ArrowUp` (`38`) / `Menu` (`407`/`18`): Toggle Pairing QR Overlay.
* `ArrowDown` (`40`): Toggle minimal TV Settings / Passphrase Reset drawer.
* `MediaPlayPause` / `MediaPlay` (`415`) / `MediaPause` (`19`): Play/Pause.
* `Escape` / `Backspace` / LG Back (`461`): Close any open overlay.

### C. TV Safe Margins & Visual Stage Placeholder
* All HUD overlays, the `YouTubeCornerWidget`, and `PairingOverlay` must respect a **4% safe margin** (`padding: 4vh 4vw`) to prevent TV overscan clipping.
* `YouTubeCornerWidget.svelte`: Positioned at `bottom: 4vh; right: 4vw; width: 220px; height: 220px;` (meeting YouTube's minimum visible size requirement) with rounded corners, subtle border, and `pointer-events: none` (except when unlocking/interacting) when playing YT tracks. Completely collapsed/hidden when playing `<audio>` tracks.
* `VisualStage.svelte`: Takes `100vw × 100vh` behind all overlays (`z-index: 0`). For now, render a minimal dark ambient placeholder showing a subtle animated CSS pulse and current track title in a small corner, exposing props/store access (`playbackSnapshot`, `audioElement`) so rich custom visuals can be dropped in later without refactoring.

---

## 8. Remote Mode UX (`RemoteView.svelte`)

* Reads `?room=<tvRoomId>` from the hash URL (`#/remote?room=...`). If missing, shows a simple input to enter the Room ID manually (saved in `localStorage` once entered).
* **Connection Status Banner:** Shows `Connecting...`, `Connected to TV`, or `Disconnected (Retrying...)` with a manual Reconnect button.
* **Auth Screen:**
  * If `SETUP_REQUIRED`: Displays *"Welcome! Set a passphrase to protect your TV:"* + input + optional device nickname.
  * If `LOGIN_REQUIRED`: Auto-attempts saved passphrase; if missing/wrong, prompts for passphrase. Includes a *"Forget saved passphrase"* button.
* **Main Remote Dashboard (Mobile-first dark UI):**
  1. **Now Playing Card:** Title, source badge (`File` / `YouTube`), progress scrubber, Play/Pause, Prev, Next, Loop (`Off`/`Queue`/`One`), Shuffle.
  2. **Add Music Bar:**
     * **YouTube Tab:** Paste any `youtube.com`, `youtu.be`, or `music.youtube.com` link (single video, 1-hour mix, or playlist). `youtubeParser.ts` detects `list=` vs `v=` and lets the user choose *"Queue Video"* or *"Queue Full Playlist"* if both are present in the URL.
     * **Upload File Tab:** `<input type="file" accept=".mp3,.m4a,audio/mpeg,audio/mp4" multiple>` — chunks files at 16 KB over WebRTC with a visible upload progress bar, queueing each track on completion.
  3. **Up Next Queue List:** Drag-to-reorder (or simple Up/Down arrow buttons for reliable mobile touch), Play Immediately (tap item), and Remove (`×`) button.

---

## 9. Acceptance Checklist for Implementing AI

1. Refreshing the TV page restores the queue, current track, and approximate timestamp (`currentTimeSec`), and displays the 1-click "Start Audio" prompt without crashing.
2. Opening `#/remote?room=...` on Phone A when no passphrase exists prompts Phone A to create the passphrase; Phone B connecting afterwards is prompted to enter that exact passphrase.
3. Closing Phone A's browser tab or turning off Phone A's Wi-Fi leaves the TV music playing smoothly with zero errors or interruptions.
4. Adding a YouTube playlist URL queues and plays it inside the 220×220px corner widget; advancing to a local/uploaded MP3 hides the YouTube widget completely and restores full-screen `VisualStage`.
5. `npm run build` outputs static files into `dist/` with relative `./` asset paths and legacy browser polyfills included.
