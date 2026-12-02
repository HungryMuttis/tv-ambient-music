# TV Ambient Music

A 100% client-side Svelte + Vite ambient music player for TV browsers, controlled from a phone.
No backend: the TV is the WebRTC host (via PeerJS free signaling) and phones are remotes.
See [SPEC.md](./SPEC.md) for the full requirements and [AGENTS.md](./AGENTS.md) for repository
development and Git identity rules.

## Features

- **TV Mode** (`#/`): full-screen ambient visual stage, one-press audio unlock, hidden QR pairing
  overlay, and legacy TV-remote keybinds.
- **Remote Mode** (`#/remote?room=<roomId>`): passphrase-protected mobile dashboard with now-playing
  controls, YouTube link queueing, and phone file uploads streamed to the TV in 16 KB chunks.
- Queue is restored across TV refreshes (queue, current track, approximate timestamp).
- Playback keeps running when a phone disconnects — remotes are optional and never pause the TV.

## Development

```sh
npm install
npm run dev
```

## Testing on your PC (as the TV) and your phone (as the remote)

1. Start the dev server bound to your LAN so the phone can reach it:

   ```sh
   npm run dev:host
   ```

2. On the **PC (TV)**, open the **Network** URL that Vite prints (for example
   `http://192.168.1.50:5173/`), **not** `localhost` — the QR code uses the page host, so the
   phone must be able to resolve it.
3. Press **Enter / Click** once on the PC to unlock audio.
4. Press **Up** (or click the small icon in the bottom-right) to reveal the pairing QR code.
5. On the **phone**, scan the QR code (or open `http://<LAN-IP>:5173/#/remote?room=<roomId>`).
6. The first phone sets a passphrase; later phones log in with it.

> Note: on a plain `http://` LAN address, `crypto.subtle` is unavailable, so the passphrase hash
> uses the built-in pure-JS SHA-256 fallback. This is expected and works fine. On GitHub Pages
> (HTTPS) the native Web Crypto path is used.

## Troubleshooting the phone ↔ TV connection

The phone and TV connect peer-to-peer over WebRTC; PeerJS is used only for signaling, so both
devices need internet access to reach the broker. The app is **direct-by-default** — on the same
Wi‑Fi the two devices talk straight to each other — and a built-in relay is kept **only as a
fallback** for networks that block peer-to-peer traffic. If the phone sits on **Connecting…**, open
the **Diagnostics** panel at the bottom of the phone page (the TV has the same panel under
**ArrowDown → Connection**). It shows the live signaling / data-channel / ICE state, the ICE
candidate addresses gathered (real IPs vs. hidden mDNS names), which candidate pair won, and a
timestamped log.

### Why a direct connection can still fail

On a secure origin Chrome replaces the real local IP in ICE *host* candidates with a random
`<uuid>.local` mDNS name. Two devices on the same Wi‑Fi can then only find each other if multicast
DNS actually crosses the network — which many routers, guest networks, band‑steered APs and TV
browsers block.

The fix is the **local-network assist**: the app asks for a throwaway microphone permission, which
makes Chrome reveal the real LAN IP in the host candidates, so the phone and TV connect directly.
The stream is never recorded or transmitted, and it is stopped as soon as the data channel opens.

- The **phone** requests this automatically when it connects. If the prompt doesn’t appear (some
  browsers require a tap), tap anywhere on the page or the **Enable direct connection** button.
- The **TV** can do the same from **Settings → Connection → Enable direct connection** (a TV with
  no microphone simply can’t — one side is enough).

What the panel tells you:

| Symptom | Meaning | What to do |
| --- | --- | --- |
| **Signaling** never reaches `open` | The phone can’t reach the PeerJS broker `0.peerjs.com` (offline, DNS filter, captive portal) | Confirm the phone has internet; try another network/DNS |
| **Direct assist: off — mDNS names only**, candidates show `(hidden)` | The browser is hiding the real LAN IP and the network won’t resolve the mDNS name | Tap **Enable direct connection** and allow microphone access, then **Reconnect** |
| **Direct assist: on**, candidates show real IPs, **Data** still stuck | The network blocks peer‑to‑peer traffic entirely (AP/client isolation) | The built-in relay should take over automatically; if it still fails, check the relay below or use a network without client isolation |
| Candidates include `relay` but it still fails | The relay rejected the credentials | Re‑check the Metered app name / API key, or the TURN URL / username / password |

### Relay fallback

Direct connections are preferred, but a relay **is shipped in the build** (`TURN_SERVERS` in
`src/config/defaults.ts`) so a locked-down network still works with no setup — in particular the
**TV never needs credentials entered with the remote**. It is a free Metered TURN over TCP/TLS
(UDP TURN is blocked on some networks):

| Setting | Value |
| --- | --- |
| TURN URL | `turn:eu-central.relay.metered.ca:80?transport=tcp` |
| TURN URL (TLS) | `turns:eu-central.relay.metered.ca:443?transport=tcp` |
| Username | `fb028a5b077a6a20214b57f9` |
| Credential | `H2+/F1DJKsYvcqbe` |

These are baked into every build, so you normally never type them. If the relay is down or the
credential is rotated, add your own from the phone’s **Advanced connection help** section:

- **Metered free relay** — sign up free at [metered.ca](https://www.metered.ca)
  (**no credit card required**; ~20 GB/month on Open Relay). Open **TURN Server → Credentials**,
  then paste your **app name** and **API key** into the phone panel. The app fetches a ready‑to‑use
  ICE server list over HTTPS on every connect. The API key is credential‑scoped and designed to be
  safe in front‑end code. Note: settings are saved per browser **origin**, so a phone that used the
  LAN URL will need the values entered again on the GitHub Pages URL (or set `METERED_CONFIG` in
  `src/config/defaults.ts` to apply it everywhere with no per‑device setup).
- **Custom TURN relay** — paste any TURN server(s) (`turn:host:3478`, comma‑separated for several
  transports, optional username/password). The built-in relay above can be pasted here verbatim if
  you need to enter it by hand.

Both options are saved in the phone’s `localStorage` and applied to every reconnect. Only one side
needs a relay for the connection to work. To disable the built-in relay entirely, empty
`TURN_SERVERS` in `src/config/defaults.ts`.

## Validation and production build

```sh
npm run check
npm run build
```

The production build is written to `dist/` and uses relative asset paths for static hosting.

## Deploying to GitHub Pages

`.github/workflows/deploy.yml` builds and publishes the app on every push to `main`/`master`.

1. Push the repository to GitHub.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. The app is served at `https://<user>.github.io/<repo>/` — hash routing means refreshes never 404.

## Tech notes

- Svelte 5 + Vite + TypeScript, `@vitejs/plugin-legacy` targeting `chrome >= 58`.
- `base: './'` and hash routing (`#/`, `#/remote`) so the app works under any Pages sub-path.
- `peerjs` for WebRTC data channels, `qrcode` for canvas QR rendering, `idb-keyval` for storing
  phone-uploaded audio blobs without loading them all into memory.
- ICE prefers a direct LAN connection and ships a Metered TURN relay as a fallback
  (`src/config/defaults.ts`); `src/core/ice.ts` holds a throwaway microphone stream while ICE gathers
  so Chrome exposes real host IPs, and merges in an optional runtime relay — a free Metered account
  (app name + API key, fetched from their REST API) or a pasted TURN relay — saved from the phone’s
  Diagnostics panel. `src/core/diagnostics.ts` provides the console + on-screen connection telemetry.
