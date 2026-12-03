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

  // Stable, seeded randomness: no random re-layout on playback updates.
  const noise = (seed: number) => {
    const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453
    return value - Math.floor(value)
  }

  // Window snow, tree lights and mantel garland share the same stable noise.
  const paneFlakes = Array.from({ length: 46 }, (_, i) => ({
    x: 150 + noise(i * 5 + 2001) * 290,
    r: 1.4 + noise(i * 5 + 2002) * 2.4,
    duration: 7 + noise(i * 5 + 2003) * 9,
    phase: noise(i * 5 + 2004),
  }))

  // Lights sit along sagging strings that wrap around the tree.
  const strings = [
    { y: 352, half: 56, count: 5 },
    { y: 440, half: 92, count: 7 },
    { y: 535, half: 128, count: 9 },
    { y: 635, half: 164, count: 11 },
  ]
  const lightColours = ['#ffd978', '#ff7a66', '#8fd7ff', '#fff3d6']
  const lights = strings.flatMap((string, row) =>
    Array.from({ length: string.count }, (_, i) => {
      const t = (i / (string.count - 1)) * 2 - 1
      return {
        x: 1305 + t * string.half,
        y: string.y + (1 - t * t) * 30,
        colour: lightColours[(i + row) % lightColours.length],
        delay: noise(row * 31 + i + 3001) * 3,
      }
    }),
  )

  const sparks = Array.from({ length: 14 }, (_, i) => ({
    x: 735 + noise(i * 3 + 5001) * 130,
    r: 2 + noise(i * 3 + 5002) * 2,
    duration: 1.4 + noise(i * 3 + 5003) * 1.8,
    delay: noise(i * 3 + 5004) * 3,
  }))

  const garland = Array.from({ length: 25 }, (_, i) => {
    const x = 560 + i * 20
    const dip = Math.abs(Math.sin((i / 8) * Math.PI)) * 28
    return { x, y: 452 + dip, colour: lightColours[i % lightColours.length], delay: noise(i + 4001) * 3 }
  })
</script>

<div class="stage" aria-hidden="true">
  <svg class="stage__scene" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#12261f" />
        <stop offset="1" stop-color="#2a4638" />
      </linearGradient>
      <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#5a3424" />
        <stop offset="1" stop-color="#25140f" />
      </linearGradient>
      <linearGradient id="night" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#0b1d38" />
        <stop offset="1" stop-color="#3a5a78" />
      </linearGradient>
      <radialGradient id="fire-glow">
        <stop stop-color="#ffb04d" stop-opacity=".5" />
        <stop offset="1" stop-color="#ffb04d" stop-opacity="0" />
      </radialGradient>
      <clipPath id="window-glass">
        <path d="M150 300q145-120 290 0v320H150z" />
      </clipPath>
    </defs>

    <!-- Room: panelled wall and plank floor. -->
    <path fill="url(#wall)" d="M0 0h1600v900H0z" />
    <path d="M80 0v690M240 0v690M400 0v690M560 0v690M720 0v690M880 0v690M1040 0v690M1200 0v690M1360 0v690M1520 0v690" stroke="#e8d7a8" stroke-opacity=".06" stroke-width="3" />
    <path fill="url(#floor)" d="M0 690h1600v210H0z" />
    <path d="M0 690h1600" stroke="#8a5a3c" stroke-width="14" />
    <path d="M0 742h1600M0 806h1600M0 872h1600" stroke="#1c0f0b" stroke-opacity=".5" stroke-width="3" />

    <!-- Window onto a snowy night. -->
    <path d="M130 300q165-142 330 0v340H130z" fill="#7a4b33" />
    <g clip-path="url(#window-glass)">
      <path fill="url(#night)" d="M140 190h310v440H140z" />
      <circle cx="370" cy="320" r="30" fill="#f5e7c5" />
      <circle cx="383" cy="310" r="27" fill="#16304f" />
      <path d="M150 560l35-85 30 60 38-110 40 105 32-70 35 80 33-95 47 115v70H150z" fill="#17363d" />
      <path d="M150 575q80-35 150-8t140-10v70H150z" fill="#cfe0e4" />
      <g class="sleigh" fill="#07111f">
        <path d="M0 8q4 22 30 20h22l8-22-16 8H20zM2 34h60q10 0 10-9" stroke="#07111f" stroke-width="3" />
        <circle cx="30" cy="0" r="9" /><path d="m22-6 8-16 9 15z" />
        <path d="M60 14 150 8" stroke="#c99b5c" stroke-width="2" />
        <path d="M82 8h30v12H82zm28 0 8-14 9 4-6 14zM85 20l-9 15m14-15 2 16m14-16-3 15m7-15 12 12" stroke="#07111f" stroke-width="4" />
        <path d="M130 2h30v12h-30zm28 0 8-14 9 4-6 14zM133 14l-9 15m14-15 2 16m14-16-3 15m7-15 12 12" stroke="#07111f" stroke-width="4" />
        <circle cx="176" cy="-9" r="3.5" fill="#ff5a4d" stroke="none" />
      </g>
      {#each paneFlakes as flake, i (i)}
        <circle class="pane-flake" cx={flake.x} cy="0" r={flake.r} fill="#fffaf0" style="animation-duration: {flake.duration}s; animation-delay: -{flake.duration * flake.phase}s" />
      {/each}
    </g>
    <path d="M295 215v405M150 420h290" stroke="#7a4b33" stroke-width="10" />
    <path d="M112 625h366v24H112z" fill="#8f5b3d" />
    <path d="M122 625q40-20 90-6t90-3q70-16 166 9z" fill="#eef4ee" />
    <path d="M95 222q55-10 85 0-5 170-62 250 30 80 24 190H95zM495 222q-55-10-85 0 5 170 62 250-30 80-24 190h47z" fill="#8e2f33" />
    <path d="M97 466l33 10M493 466l-33 10" stroke="#e6c176" stroke-width="10" stroke-linecap="round" />
    <path d="M80 218h430" stroke="#c99b5c" stroke-width="10" stroke-linecap="round" />

    <!-- Wreath above the mantel. -->
    <circle cx="800" cy="320" r="68" fill="none" stroke="#1f5a3d" stroke-width="34" />
    <circle cx="800" cy="320" r="68" fill="none" stroke="#3b8058" stroke-width="22" stroke-dasharray="6 12" stroke-linecap="round" />
    <g fill="#d14b45"><circle cx="742" cy="290" r="8" /><circle cx="854" cy="283" r="8" /><circle cx="868" cy="348" r="8" /><circle cx="748" cy="363" r="8" /><circle cx="802" cy="251" r="8" /></g>
    <path d="m800 388-48-20v40zm0 0 48-20v40zM792 390l-18 52 22-10 8 4zm14 0 22 50-24-9-6 3z" fill="#c13f40" />
    <circle cx="800" cy="388" r="11" fill="#dc625a" />

    <!-- Fireplace with brick surround. -->
    <ellipse class="glow" cx="800" cy="650" rx="470" ry="290" fill="url(#fire-glow)" />
    <path d="M575 450h450v255H575z" fill="#9b5545" />
    <path d="M575 490h450M575 530h450M575 570h450M575 610h450M575 650h450M640 450v40M760 450v40M880 450v40M980 450v40M610 490v40M990 490v40M640 530v40M960 530v40M610 570v40M990 570v40M640 610v40M960 610v40M610 650v55M990 650v55" stroke="#d9a98e" stroke-opacity=".45" stroke-width="3" />
    <path d="M668 705V575q132-100 264 0v130z" fill="#190d0b" />
    <g class="flame flame--a"><path d="M722 682q-26-52 24-92-2 32 20 40-8-62 40-96-8 46 30 74 14-14 12-34 54 58 20 108z" fill="#e8632c" /></g>
    <g class="flame flame--b"><path d="M752 682q-18-40 20-66 2 24 16 28-2-40 28-62-2 34 24 54 22 22 6 46z" fill="#ffa832" /></g>
    <g class="flame flame--c"><path d="M776 682q-12-28 24-56 0 22 18 32 10 12 2 24z" fill="#ffe58a" /></g>
    {#each sparks as spark, i (i)}
      <circle class="spark" cx={spark.x} cy="650" r={spark.r} fill="#ffd36b" style="animation-duration: {spark.duration}s; animation-delay: -{spark.delay}s" />
    {/each}
    <path d="M712 668l180 30M708 698l180-30" stroke="#5c3524" stroke-width="22" stroke-linecap="round" />
    <path d="M548 705h504v28H548z" fill="#6d6863" />
    <path d="M540 418h520v34H540z" fill="#a8704a" />
    <path d="M540 418h520v8H540z" fill="#d29a6c" />

    <!-- Garland, mantel decorations and letters to Santa. -->
    <path d="M560 452q80 62 160 0 80 62 160 0 80 62 160 0" fill="none" stroke="#235c3e" stroke-width="20" stroke-linecap="round" />
    {#each garland as bulb, i (i)}
      <circle class="bulb" cx={bulb.x} cy={bulb.y} r="5" fill={bulb.colour} style="animation-delay: -{bulb.delay}s" />
    {/each}
    <g fill="#f3e6cf"><path d="M575 362h22v56h-22zM608 382h20v36h-20zM1004 372h22v46h-22z" /></g>
    <g class="flame flame--c" fill="#ffd36b"><path d="M586 336q14 18 0 25-14-7 0-25zM618 358q12 16 0 23-12-7 0-23zM1015 346q14 18 0 25-14-7 0-25z" /></g>
    <g transform="translate(885 371) rotate(-6)">
      <rect width="66" height="43" rx="3" fill="#f8edda" stroke="#bea58e" stroke-width="2" />
      <path d="m2 3 31 22L64 3" fill="none" stroke="#cbb39c" stroke-width="2" />
      <circle cx="33" cy="23" r="6" fill="#b84943" />
    </g>

    <!-- Three stockings. -->
    {#each [{ x: 615, c: '#b53c3e' }, { x: 960, c: '#2f7655' }, { x: 692, c: '#d6a24b' }] as sock (sock.x)}
      <g transform="translate({sock.x} 480)">
        <g class="sock" style="animation-delay: -{sock.x % 7}s">
        <path d="M2 0h40v66q0 28-30 30h-26q-18-8-10-24 5-8 26-12z" fill={sock.c} />
        <path d="M-2-6h48v20H-2z" fill="#f4eee0" />
        </g>
      </g>
    {/each}

    <!-- Christmas tree with twinkling light strings. -->
    <ellipse cx="1305" cy="755" rx="235" ry="30" fill="#140b08" opacity=".45" />
    <path d="M1280 680h50v70h-50z" fill="#6b432d" />
    <path d="M1305 235l-90 135h40l-100 125h48l-118 130h55l-80 80q245 65 490 0l-80-80h55l-118-130h48l-100-125h40z" fill="#1d5238" />
    <path d="M1305 235l-90 135h40l-100 125h48l-118 130h55l-80 80q120 32 245 32z" fill="#27694a" />
    <path d="M1249 352q56 55 112 0M1213 440q92 62 184 0M1177 535q128 62 256 0M1141 635q164 62 328 0" fill="none" stroke="#e6c176" stroke-opacity=".5" stroke-width="2" />
    {#each lights as light, i (i)}
      <g class="bulb" style="animation-delay: -{light.delay}s">
        <circle cx={light.x} cy={light.y} r="14" fill={light.colour} opacity=".22" />
        <circle cx={light.x} cy={light.y} r="6" fill={light.colour} />
      </g>
    {/each}
    <g fill="#c8433f"><circle cx="1290" cy="318" r="12" /><circle cx="1348" cy="420" r="13" /><circle cx="1230" cy="520" r="14" /><circle cx="1380" cy="592" r="14" /><circle cx="1205" cy="682" r="15" /></g>
    <g fill="#e3b657"><circle cx="1262" cy="428" r="12" /><circle cx="1368" cy="512" r="13" /><circle cx="1288" cy="612" r="14" /><circle cx="1405" cy="690" r="15" /></g>
    <circle class="glow" cx="1305" cy="228" r="58" fill="url(#fire-glow)" />
    <path d="m1305 190 11 26 28 3-21 19 6 28-24-15-24 15 6-28-21-19 28-3z" fill="#ffdc72" />

    <!-- Presents under the tree. -->
    <g>
      <path d="M1085 690h110v90h-110z" fill="#b53c3e" /><path d="M1130 690h20v90h-20z" fill="#f0d58c" />
      <path d="M1180 728h90v68h-90z" fill="#3f6f9a" /><path d="M1217 728h16v68h-16z" fill="#f4eee0" />
      <path d="M1370 702h120v86h-120z" fill="#d6a24b" /><path d="M1421 702h18v86h-18z" fill="#8e2f33" />
      <path d="M1140 690q-38-34-6-30 14 6 6 30 38-34 6-30M1430 702q-38-34-6-30 14 6 6 30 38-34 6-30" fill="none" stroke="#f0d58c" stroke-width="6" />
    </g>

    <!-- Rug, a sleeping cat, and cocoa by the fire. -->
    <ellipse cx="800" cy="815" rx="370" ry="70" fill="#8e2f33" />
    <ellipse cx="800" cy="815" rx="325" ry="55" fill="none" stroke="#f0d9ac" stroke-width="5" stroke-dasharray="14 12" />
    <g class="cat">
      <ellipse cx="700" cy="800" rx="86" ry="40" fill="#d58a4a" />
      <circle cx="632" cy="798" r="32" fill="#df9856" />
      <path d="m606 782 3-34 24 20zm29-15 24-17 1 34z" fill="#df9856" />
      <path d="M617 798q7 7 14 0m10 0q7 7 14 0" fill="none" stroke="#5a3424" stroke-width="3" stroke-linecap="round" />
      <path class="tail" d="M780 805q18 34-62 32h-50" fill="none" stroke="#b96f37" stroke-width="17" stroke-linecap="round" />
      <path d="M690 763q8 14 3 27m27-27q9 14 5 29m24-20q8 11 5 23" fill="none" stroke="#b96f37" stroke-width="7" stroke-linecap="round" />
    </g>
    <path d="M915 775h54v38q-27 18-54 0z" fill="#f4eee0" />
    <path d="M969 783q26 3 0 24" fill="none" stroke="#f4eee0" stroke-width="7" />
    <ellipse cx="942" cy="775" rx="27" ry="7" fill="#6b3f2a" />
    <g class="steam" fill="none" stroke="#fff3df" stroke-width="4" stroke-linecap="round"><path d="M930 758q-12-14 0-27t0-27M953 758q-12-14 0-27t0-27" /></g>
  </svg>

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

  /* Falling snow stays behind the window glass. */
  .pane-flake { animation: pane-fall linear infinite; }
  @keyframes pane-fall {
    from { transform: translate(-8px, 190px); }
    to { transform: translate(14px, 630px); }
  }

  .bulb { animation: twinkle 3s ease-in-out infinite; }
  @keyframes twinkle {
    0%, 100% { opacity: 1; }
    50% { opacity: .35; }
  }

  .glow { animation: glow 2.6s ease-in-out infinite alternate; }
  @keyframes glow {
    from { opacity: .7; }
    to { opacity: 1; }
  }

  .flame { transform-origin: 800px 682px; }
  g[fill="#ffd36b"].flame { animation-name: glow; }
  .flame--a { animation: flicker 1.3s ease-in-out infinite alternate; }
  .flame--b { animation: flicker .9s ease-in-out -.4s infinite alternate; }
  .flame--c { animation: flicker .7s ease-in-out -.2s infinite alternate; }
  @keyframes flicker {
    from { transform: scale(1, .92) skewX(-3deg); }
    to { transform: scale(.95, 1.07) skewX(3deg); }
  }

  .cat { transform-origin: 700px 840px; animation: breathe 4s ease-in-out infinite alternate; }
  @keyframes breathe {
    from { transform: scale(1, 1); }
    to { transform: scale(1.01, 1.04); }
  }

  .steam { animation: steam 3.5s ease-out infinite; }
  @keyframes steam {
    0% { transform: translateY(10px); opacity: 0; }
    40% { opacity: .55; }
    100% { transform: translateY(-18px); opacity: 0; }
  }

  .sleigh { animation: sleigh 11s linear infinite; }
  @keyframes sleigh {
    0% { transform: translate(-60px, 370px) scale(.8); }
    35% { transform: translate(220px, 285px) scale(.8); }
    65%, 100% { transform: translate(520px, 250px) scale(.8); }
  }

  .spark { animation: spark ease-out infinite; }
  @keyframes spark {
    0% { transform: translate(0, 0); opacity: 1; }
    100% { transform: translate(14px, -105px); opacity: 0; }
  }

  .sock { transform-origin: 22px 0; animation: swing 2.4s ease-in-out infinite alternate; }
  @keyframes swing {
    from { transform: rotate(-7deg); }
    to { transform: rotate(7deg); }
  }

  .tail { transform-origin: 780px 805px; animation: tail 1.8s ease-in-out infinite alternate; }
  @keyframes tail {
    from { transform: rotate(-4deg); }
    to { transform: rotate(11deg); }
  }

  @media (prefers-reduced-motion: reduce) {
    .sleigh, .spark { display: none; }
    .sock, .tail { animation: none; }
    .pane-flake, .bulb, .glow, .flame, .cat, .steam { animation: none; }
    .pane-flake { display: none; }
  }

  .stage__now {
    position: absolute;
    left: var(--safe-x);
    bottom: var(--safe-y);
    max-width: 40vw;
    overflow: hidden;
    color: #f9efd9;
    font-size: clamp(12px, 1.4vmin, 18px);
    letter-spacing: .04em;
    white-space: nowrap;
    text-overflow: ellipsis;
    opacity: .75;
  }
</style>
