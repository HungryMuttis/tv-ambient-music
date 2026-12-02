<script lang="ts">
  // Decorative TV backdrop. Playback and controls remain owned by TvView.
  import type { Readable } from 'svelte/store'
  import type { PlaybackSnapshot } from '../core/types'

  interface Props {
    playbackSnapshot: Readable<PlaybackSnapshot>
    audioElement?: HTMLAudioElement | null
  }

  let { playbackSnapshot }: Props = $props()
  const title = $derived($playbackSnapshot.currentItem?.title ?? '')

  // Stable, individually timed flakes: no random re-layout on playback updates.
  const noise = (seed: number) => {
    const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453
    return value - Math.floor(value)
  }
  const flakes = Array.from({ length: 210 }, (_, i) => ({
    x: -25 + noise(i * 9 + 1) * 125,
    stillX: noise(i * 9 + 2) * 100,
    stillY: noise(i * 9 + 3) * 100,
    size: 1.8 + noise(i * 9 + 4) * 3.4,
    duration: 12 + noise(i * 9 + 5) * 23,
    phase: noise(i * 9 + 6),
    drift: 12 + noise(i * 9 + 7) * 13,
    opacity: .35 + noise(i * 9 + 8) * .5,
    sway: 2 + noise(i * 9 + 9) * 5,
  }))
</script>

<div class="stage" aria-hidden="true">
  <svg class="stage__scene" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#0d2237" />
        <stop offset="0.58" stop-color="#24465a" />
        <stop offset="1" stop-color="#76909a" />
      </linearGradient>
      <linearGradient id="snow" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#e4ede8" />
        <stop offset="1" stop-color="#94b3b9" />
      </linearGradient>
      <linearGradient id="snowman" x1="0" y1="0" x2="1" y2="1">
        <stop stop-color="#fffaf0" />
        <stop offset="1" stop-color="#b9d2cf" />
      </linearGradient>
      <linearGradient id="postbox" x1="0" y1="0" x2="1" y2="0">
        <stop stop-color="#8c3436" />
        <stop offset="0.5" stop-color="#bd514b" />
        <stop offset="1" stop-color="#823332" />
      </linearGradient>
      <!-- Reveal mail above the pouch, then conceal it below the mailbox slot. -->
      <clipPath id="mail-flight-area" clipPathUnits="userSpaceOnUse">
        <path d="M0 0h1600v608h-532v42H0z" />
      </clipPath>
      <radialGradient id="moon-glow">
        <stop stop-color="#f9e5b2" stop-opacity=".25" />
        <stop offset="1" stop-color="#f9e5b2" stop-opacity="0" />
      </radialGradient>
      <symbol id="fir" viewBox="0 0 120 210">
        <path d="M54 170h12v40H54z" fill="#3b514b" />
        <path d="M60 4 26 68h14L14 111h16L4 163q56 25 112 0L90 111h16L80 68h14z" fill="#183d39" />
        <path d="M60 4 26 68h14L14 111h16L4 163q27 12 56 12z" fill="#24534b" />
        <path d="M60 4 47 30q13 5 26 0zM40 68l-8 14q28 9 56 0l-8-14q-20 8-40 0zM30 111l-9 15q39 12 78 0l-9-15q-30 9-60 0zM10 153l-6 10q56 25 112 0l-6-10q-50 17-100 0z" fill="#d8e7df" opacity=".85" />
      </symbol>
      <symbol id="cottage" viewBox="0 0 250 210">
        <path d="M165 29h28v63h-28z" fill="#644a48" />
        <path d="M160 30h38v9h-38z" fill="#e7ede1" />
        <path d="M30 93 125 20l95 73v107H30z" fill="#b88169" />
        <path d="M125 20 220 93v107h-95z" fill="#9a6558" />
        <path d="M17 94 125 11l108 83-7 13-101-73L24 107z" fill="#574e50" />
        <path d="M17 94 125 11l108 83-3 8L125 27 20 103z" fill="#eff2e6" />
        <path d="M19 101q15 3 26-5m156 0q14 8 29 5" fill="none" stroke="#dce7dd" stroke-width="6" stroke-linecap="round" />
        <rect x="51" y="116" width="43" height="43" rx="2" fill="#583d3b" />
        <rect x="56" y="121" width="33" height="33" fill="#f4c782" />
        <path d="M72.5 121v33M56 137.5h33" stroke="#8c6251" stroke-width="3" />
        <rect x="155" y="116" width="43" height="43" rx="2" fill="#583d3b" />
        <rect x="160" y="121" width="33" height="33" fill="#f4c782" />
        <path d="M176.5 121v33M160 137.5h33" stroke="#8c6251" stroke-width="3" />
        <path d="M107 200v-52a18 18 0 0 1 36 0v52" fill="#5b4442" />
        <circle cx="135" cy="174" r="2" fill="#e8ca91" />
        <path d="M28 200h194" stroke="#e4ede1" stroke-width="8" stroke-linecap="round" />
      </symbol>
    </defs>

    <!-- A quiet winter sky and distant woodland give the village depth. -->
    <path fill="url(#sky)" d="M0 0h1600v900H0z" />
    <circle cx="1240" cy="177" r="130" fill="url(#moon-glow)" />
    <circle cx="1240" cy="177" r="35" fill="#f5e7c5" />
    <circle cx="1253" cy="166" r="31" fill="#244354" />
    <g fill="#f7e7bf" opacity=".7">
      <circle cx="207" cy="137" r="2" /><circle cx="322" cy="230" r="2.5" />
      <circle cx="444" cy="116" r="1.8" /><circle cx="575" cy="220" r="2" />
      <circle cx="1055" cy="139" r="2" /><circle cx="1150" cy="265" r="2.5" />
      <circle cx="1374" cy="102" r="2" /><circle cx="1467" cy="248" r="1.8" />
      <path d="M354 145v16m-8-8h16M1090 231v14m-7-7h14M1420 171v14m-7-7h14" stroke="#f7e7bf" stroke-width="1.5" />
    </g>
    <path d="M0 515q170-80 324-23t307-7q147-58 297-10t310-4q186-52 362 19v410H0z" fill="#547570" />
    <g fill="#325a55" opacity=".8">
      <path d="M0 514l35-90 27 63 31-115 38 115 26-63 34 83 31-112 38 120 31-87 30 79 36-116 39 120 30-85 33 91 27-83 38 95H0z" />
      <path d="M1010 514l30-102 35 91 29-69 34 72 34-118 41 120 26-74 35 74 35-115 36 115 30-88 29 80 36-109 36 119 32-89 32 95v45h-590z" />
    </g>
    <!-- Distant homes and firs sit behind the larger village buildings. -->
    <g opacity=".8">
      <use href="#cottage" x="15" y="455" width="125" height="105" />
      <use href="#cottage" x="542" y="466" width="126" height="106" />
      <use href="#cottage" x="715" y="449" width="145" height="122" />
      <use href="#cottage" x="910" y="465" width="123" height="103" />
      <use href="#cottage" x="1501" y="454" width="125" height="105" />
      <use href="#fir" x="106" y="436" width="69" height="121" />
      <use href="#fir" x="408" y="432" width="73" height="128" />
      <use href="#fir" x="610" y="408" width="82" height="144" />
      <use href="#fir" x="677" y="453" width="62" height="109" />
      <use href="#fir" x="843" y="414" width="85" height="149" />
      <use href="#fir" x="967" y="443" width="69" height="121" />
      <use href="#fir" x="1113" y="420" width="77" height="135" />
      <use href="#fir" x="1371" y="413" width="78" height="137" />
    </g>

    <!-- A little village, with individually lit windows and snowy roofs. -->
    <use href="#cottage" x="120" y="397" width="250" height="210" />
    <use href="#cottage" x="376" y="453" width="165" height="139" />
    <use href="#cottage" x="1066" y="448" width="172" height="145" />
    <use href="#cottage" x="1235" y="383" width="265" height="223" />
    <use href="#fir" x="30" y="374" width="115" height="201" />
    <use href="#fir" x="309" y="430" width="92" height="161" />
    <use href="#fir" x="505" y="436" width="82" height="144" />
    <use href="#fir" x="1019" y="424" width="88" height="154" />
    <use href="#fir" x="1195" y="423" width="88" height="154" />
    <use href="#fir" x="1450" y="359" width="130" height="228" />

    <!-- Snowbanks overlap the trees' and houses' bases, grounding the village. -->
    <path d="M0 573q227-75 430-21t370-7q184-61 370 0t430-12v367H0z" fill="#a9c5c0" />
    <path d="M0 629q247-62 469-20t437-4q231-46 435 0t259-4v299H0z" fill="#d0e1dc" />

    <!-- Small firs and snowy hedges fill the middle hill. -->
    <g opacity=".9">
      <use href="#fir" x="170" y="564" width="48" height="84" />
      <use href="#fir" x="225" y="580" width="37" height="65" />
      <use href="#fir" x="705" y="564" width="52" height="91" />
      <use href="#fir" x="760" y="583" width="39" height="68" />
      <use href="#fir" x="850" y="561" width="49" height="86" />
      <use href="#fir" x="1290" y="559" width="52" height="91" />
      <use href="#fir" x="1340" y="581" width="38" height="67" />
    </g>
    <g fill="none" stroke="#7d9d91" stroke-width="3" stroke-linecap="round" opacity=".8">
      <path d="M285 659q36-20 76-3m-63-6-4-14m22 10 2-15m20 17 8-13M920 660q34-19 72-5m-58-5-5-13m23 8 1-14m20 16 7-13M1393 663q35-18 72-2m-58-7-4-13m21 9 2-14m19 16 8-12" />
    </g>
    <g fill="#edf3e9" opacity=".85">
      <ellipse cx="318" cy="646" rx="19" ry="4" /><ellipse cx="956" cy="646" rx="19" ry="4" /><ellipse cx="1424" cy="651" rx="19" ry="4" />
    </g>

    <path d="M0 710q218-75 451-25t441 0q251-61 462-6t246-2v223H0z" fill="url(#snow)" />
    <path d="M715 900q31-99 171-220 59-50 74-87-48 76-150 121-157 68-217 186z" fill="#f0f3e8" opacity=".65" />
    <path d="M0 814q178-52 377-8m711 22q230-65 512-3" fill="none" stroke="#edf3e9" stroke-width="5" stroke-linecap="round" opacity=".65" />
    <!-- Footprints and drifts bring a little life to the open snow. -->
    <g fill="#88aaa8" opacity=".4">
      <ellipse cx="728" cy="828" rx="12" ry="4" transform="rotate(-20 728 828)" />
      <ellipse cx="751" cy="804" rx="10" ry="3.5" transform="rotate(-20 751 804)" />
      <ellipse cx="778" cy="783" rx="9" ry="3" transform="rotate(-20 778 783)" />
      <ellipse cx="802" cy="765" rx="8" ry="3" transform="rotate(-20 802 765)" />
      <ellipse cx="826" cy="749" rx="7" ry="2.5" transform="rotate(-20 826 749)" />
    </g>
    <g fill="none" stroke="#f1f6ed" stroke-width="4" stroke-linecap="round" opacity=".7">
      <path d="M173 729q31-10 61-2m405-7q25-8 49-2m197-21q30-8 60 1m278 27q34-9 68 0M209 857q35-8 66-1m930 8q32-9 64-1" />
    </g>
    <use href="#fir" x="-40" y="528" width="175" height="306" />
    <use href="#fir" x="1457" y="508" width="177" height="310" />

    <!-- A proper postbox, with a letter slot and an envelope emblem. -->
    <g transform="translate(1010 491)">
      <ellipse cx="100" cy="292" rx="107" ry="17" fill="#577e7e" opacity=".25" />
      <path d="M81 205h38v75H81z" fill="#744b46" />
      <path d="M63 274h74v13H63z" fill="#6c4945" />
      <path d="M35 92a65 65 0 0 1 130 0v124H35z" fill="url(#postbox)" stroke="#773332" stroke-width="4" />
      <path d="M35 93a65 65 0 0 1 130 0" fill="none" stroke="#e9eee4" stroke-width="14" stroke-linecap="round" />
      <path d="M39 92q61 12 122 0" fill="none" stroke="#d5e3db" stroke-width="5" />
      <rect x="58" y="111" width="84" height="13" rx="5" fill="#663331" />
      <rect x="63" y="115" width="74" height="4" rx="2" fill="#302d2a" />
      <rect x="69" y="145" width="62" height="43" rx="3" fill="#f1e5ce" />
      <path d="m70 147 30 22 30-22M70 186l21-19m39 19-21-19" fill="none" stroke="#bb8d72" stroke-width="2" />
      <path d="M92 168c0-6 6-7 8-3 2-4 8-3 8 3 0 5-8 10-8 10s-8-5-8-10z" fill="#b64f49" />
      <path d="M43 206h114" stroke="#e5b49a" stroke-opacity=".5" stroke-width="2" />
    </g>

    <!-- The snowman is a friendly post helper with a shoulder pouch. -->
    <g transform="translate(405 404)">
      <ellipse cx="140" cy="388" rx="145" ry="20" fill="#577e7e" opacity=".25" />
      <path d="M67 224 24 195 8 199m16-4-5-17m25 29-9 15M210 221l45-35 17 2m-17-2 4-17m-18 29 12 10" fill="none" stroke="#76554a" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" />
      <ellipse cx="140" cy="300" rx="105" ry="85" fill="url(#snowman)" />
      <circle cx="140" cy="186" r="76" fill="url(#snowman)" />
      <circle cx="140" cy="92" r="59" fill="url(#snowman)" />
      <!-- The knitted cap and curved brim hug the head rather than ending flat. -->
      <path d="M85 79Q84 41 103 20Q119 3 142 3q26 0 42 20 15 19 14 54-54 19-113 2z" fill="#a83f3e" />
      <path d="M86 65q4-11 13-9 42 14 82 0 10-3 15 7l4 12q1 8-7 10-53 15-105 0-8-2-6-10z" fill="#d26556" stroke="#a83f3e" stroke-width="2" />
      <path d="M92 68q48 14 96 0" fill="none" stroke="#f0c3a0" stroke-width="3" stroke-linecap="round" stroke-dasharray="4 5" />
      <circle cx="143" cy="2" r="13" fill="#f5e8d3" />
      <circle cx="119" cy="96" r="4.5" fill="#344849" /><circle cx="159" cy="96" r="4.5" fill="#344849" />
      <circle cx="106" cy="112" r="8" fill="#e79e95" opacity=".6" /><circle cx="170" cy="112" r="8" fill="#e79e95" opacity=".6" />
      <path d="m137 103 32 8-31 5z" fill="#d98b4e" />
      <path d="M126 124q13 12 27 0" fill="none" stroke="#52615a" stroke-width="3" stroke-linecap="round" />
      <!-- Rounded scarf collar, with a knot and tail layered over the wrap. -->
      <path d="M90 139q-16 1-19 12-4 12 9 18 56 25 117 0 12-5 10-17-2-10-17-13-46 19-100 0z" fill="#a83f3e" />
      <path d="M79 151q56 25 122 0" fill="none" stroke="#d26556" stroke-width="7" stroke-linecap="round" />
      <path d="M165 165q22-5 29 10 5 13 7 30l7 43q-18 9-36 7l-9-66q-2-14-7-17z" fill="#bf5049" stroke="#a83f3e" stroke-width="2" />
      <path d="M158 153q16-6 26 3 6 6 2 15-6 8-20 7-12-1-15-9-3-9 7-16z" fill="#d26556" stroke="#a83f3e" stroke-width="2" />
      <path d="m176 239 27-4m-26 11 27-4" stroke="#efb59a" stroke-width="3" />
      <circle cx="140" cy="192" r="5" fill="#52615a" /><circle cx="140" cy="217" r="5" fill="#52615a" />
      <path d="M181 157q-47 35-91 105" fill="none" stroke="#79503e" stroke-width="12" stroke-linecap="round" />
      <path d="M181 157q-47 35-91 105" fill="none" stroke="#bb8b61" stroke-width="5" stroke-linecap="round" />
      <path d="M58 250q2-12 14-12h71q12 0 14 12l6 66q1 13-12 15H65q-13-2-12-15z" fill="#a96d4d" stroke="#704a3d" stroke-width="3" />
      <ellipse cx="108" cy="246" rx="40" ry="8" fill="#704a3d" />
      <path d="M86 245v-20h42v20" fill="#f8edda" stroke="#bea58e" stroke-width="2" />
      <path d="m87 226 20 13 20-13" fill="none" stroke="#cbb39c" stroke-width="1.5" />
      <path d="M58 250q49-11 99 0l-4 28q-45 16-91 0z" fill="#c18b62" stroke="#704a3d" stroke-width="3" />
      <path d="M68 251q39-8 79 0" fill="none" stroke="#e2ba8b" stroke-width="2" stroke-dasharray="4 4" />
      <rect x="98" y="269" width="16" height="16" rx="3" fill="#e6c38c" stroke="#79503e" stroke-width="2" />
      <path d="M71 303h73" stroke="#d5a77c" stroke-width="2" opacity=".7" />
    </g>

    <!-- Letters lift from the pouch and drift into the postbox slot. -->
    <g class="flying-mail" clip-path="url(#mail-flight-area)">
      {#each [0, 1, 2] as letter (letter)}
        <g class="flying-mail__travel" style="--mail-delay: -{letter * 3}s">
          <g class="flying-mail__arc" style="--mail-delay: -{letter * 3}s">
            <g class="flying-mail__spin" style="--mail-delay: -{letter * 3}s">
              <rect x="-19" y="-12" width="38" height="24" rx="2" fill="#f8edda" stroke="#bea58e" stroke-width="1.5" />
              <path d="m-18-11 18 13 18-13" fill="none" stroke="#cbb39c" stroke-width="1.5" />
              <circle cy="2" r="3" fill="#b84943" />
            </g>
          </g>
        </g>
      {/each}
    </g>

    <!-- Small details in the foreground: a letter and winter berries. -->
    <g transform="translate(415 751) rotate(-10)">
      <rect width="72" height="47" rx="3" fill="#f8edda" stroke="#bea58e" stroke-width="2" />
      <path d="m2 3 34 24L70 3" fill="none" stroke="#cbb39c" stroke-width="2" />
      <circle cx="36" cy="25" r="5" fill="#b84943" />
    </g>
    <g fill="none" stroke="#57796c" stroke-width="4" stroke-linecap="round">
      <path d="M300 833q28-44 65-53m-41 29-13-19m30 6 8-20M1285 827q-22-40-58-49m39 26 11-19m-29 7-8-18" />
    </g>
    <g fill="#ad514c"><circle cx="311" cy="790" r="6" /><circle cx="349" cy="776" r="6" /><circle cx="365" cy="780" r="6" /><circle cx="1277" cy="785" r="6" /><circle cx="1240" cy="774" r="6" /><circle cx="1227" cy="778" r="6" /></g>

  </svg>

  <!-- Each flake falls at its own speed and sways independently. -->
  <div class="snowfall">
    {#each flakes as flake, i (i)}
      <span
        class="snowfall__flake"
        style="--x: {flake.x}%; --still-x: {flake.stillX}%; --still-y: {flake.stillY}%; --size: {flake.size}px; --duration: {flake.duration}s; --delay: -{flake.duration * flake.phase}s; --drift: {flake.drift}vw; --opacity: {flake.opacity}; --sway: {flake.sway}s"
      ><i></i></span>
    {/each}
  </div>

  <div class="stage__title-block">
    <h1>Kalėdinis Paštas</h1>
    <div class="stage__ornament"><span></span><b>✦</b><span></span></div>
  </div>

  {#if title}
    <div class="stage__now">{title}</div>
  {/if}
</div>

<style>
  .stage {
    position: fixed;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
    background: #17384a;
  }

  .stage__scene {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
  }

  .stage__title-block {
    position: absolute;
    top: 8%;
    left: 50%;
    width: 90%;
    transform: translateX(-50%);
    text-align: center;
    color: #f9efd9;
    text-shadow: 0 2px 12px rgba(8, 31, 39, .7);
  }

  .stage__ornament span {
    width: clamp(22px, 4vw, 64px);
    height: 1px;
    background: #decaa4;
    opacity: .65;
  }

  h1 {
    margin: .2em 0 .12em;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: clamp(36px, 6.6vmin, 94px);
    font-weight: 400;
    letter-spacing: .01em;
    line-height: 1.1;
  }

  .stage__ornament {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: #e7d2ab;
    font-size: clamp(12px, 1.5vmin, 20px);
  }

  .stage__ornament b { font-weight: 400; }

  .snowfall {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }

  .snowfall__flake {
    position: absolute;
    left: var(--x);
    top: -8px;
    width: var(--size);
    height: var(--size);
    opacity: var(--opacity);
    animation: snowfall var(--duration) linear var(--delay) infinite;
  }

  .snowfall__flake i {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 50%;
    background: #fffaf0;
    animation: snow-sway var(--sway) ease-in-out var(--delay) infinite alternate;
  }

  /* Separate axes keep the travel continuous as each letter turns in flight. */
  .flying-mail__travel {
    animation: mail-across 9s linear var(--mail-delay) infinite;
  }
  .flying-mail__arc {
    animation: mail-arc 9s linear var(--mail-delay) infinite;
  }
  .flying-mail__spin {
    animation: mail-spin 9s linear var(--mail-delay) infinite;
  }

  @keyframes mail-across {
    0% { transform: translateX(512px); animation-timing-function: cubic-bezier(.3, 0, .6, 1); }
    85%, 100% { transform: translateX(1110px); }
  }
  @keyframes mail-arc {
    0% { transform: translateY(674px); animation-timing-function: ease-out; }
    60% { transform: translateY(490px); animation-timing-function: ease-in; }
    100% { transform: translateY(638px); }
  }
  @keyframes mail-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(720deg); }
  }

  @media (prefers-reduced-motion: reduce) {
    .flying-mail { display: none; }
  }

  .stage__now {
    position: absolute;
    left: var(--safe-x);
    bottom: var(--safe-y);
    max-width: 40vw;
    overflow: hidden;
    color: #183c42;
    font-size: clamp(12px, 1.4vmin, 18px);
    letter-spacing: .04em;
    white-space: nowrap;
    text-overflow: ellipsis;
    opacity: .65;
  }

  @keyframes snowfall {
    from { transform: translate(0, 0); }
    to { transform: translate(var(--drift), calc(100vh + 16px)); }
  }

  @keyframes snow-sway {
    from { transform: translateX(-7px); }
    to { transform: translateX(7px); }
  }

  @media (prefers-reduced-motion: reduce) {
    .snowfall__flake {
      left: var(--still-x);
      top: var(--still-y);
      animation: none;
    }
    .snowfall__flake i { animation: none; }
  }
</style>
