// Hoodlum Fighter - stage definitions and procedural stage renderer.
//
// Everything is drawn procedurally with Canvas 2D (no images, no network).
// Static parts of every parallax layer are baked once into offscreen canvases
// at device resolution; per frame only cheap primitives (sprites, small paths)
// are drawn for the animated bits.
//
// Coordinate system (logical units): view is view.w x 720, floor line y=600,
// world x 0..2000, camera centre view.camX. A world point x appears at screen
// x = x - camX + view.w/2. The caller has already applied the logical->device
// transform (view.scale device px per unit).

import { N_ } from './i18n.js';

export const LEVEL_COUNT = 40;

const TAU = Math.PI * 2;
const VIEW_H = 720;
const FLOOR_Y = 600;
const WORLD_W = 2000;
const U0 = -1100;          // floor texture covers world x U0..U1
const U1 = 3100;
const ZP = 900;            // camera distance to the fight plane (floor perspective)
const SIGN_FONT = 'Impact, "Arial Black", "Franklin Gothic Heavy", "Helvetica Neue", Arial, sans-serif';
const PROP_PAR = 1.3;

let CUR_RS = 1;            // resolution scale of the canvas currently being baked (for shadowBlur)

// ---------------------------------------------------------------------------
// small utilities
// ---------------------------------------------------------------------------

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash1(n) { const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s); }
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const fract = (v) => v - Math.floor(v);
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

function rgb(c) {
  if (typeof c !== 'string') return c;
  let h = c.charAt(0) === '#' ? c.slice(1) : c;
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mixA(a, b, t) {
  a = rgb(a); b = rgb(b);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function css(c, al) {
  c = rgb(c);
  const r = Math.round(clamp(c[0], 0, 255)), g = Math.round(clamp(c[1], 0, 255)), b = Math.round(clamp(c[2], 0, 255));
  return al === undefined || al >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${Math.max(0, al).toFixed(3)})`;
}
const mix = (a, b, t, al) => css(mixA(a, b, t), al);
function hex(c) { c = rgb(c); return '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join(''); }
function mul(c, k) { c = rgb(c); return [c[0] * k, c[1] * k, c[2] * k]; }

function makeCanvas(w, h) {
  w = Math.max(1, Math.ceil(w)); h = Math.max(1, Math.ceil(h));
  if (typeof document !== 'undefined' && document.createElement) {
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  throw new Error('stages.js: no canvas implementation available');
}
function freeCanvas(c) { if (c) { c.width = 0; c.height = 0; } }
function blur(c, v) { c.shadowBlur = v * CUR_RS; }

// soft radial sprites shared by every renderer (small; upscaling keeps them smooth)
const _glowCache = new Map();
function glowSprite(col) {
  let s = _glowCache.get(col);
  if (s) return s;
  const n = 64; s = makeCanvas(n * 2, n * 2);
  const c = s.getContext('2d');
  const g = c.createRadialGradient(n, n, 0, n, n, n);
  g.addColorStop(0, css(col, 1)); g.addColorStop(0.18, css(col, 0.6));
  g.addColorStop(0.45, css(col, 0.18)); g.addColorStop(1, css(col, 0));
  c.fillStyle = g; c.fillRect(0, 0, n * 2, n * 2);
  _glowCache.set(col, s); return s;
}
let _puff = null;
function puffSprite() {
  if (_puff) return _puff;
  const n = 64; _puff = makeCanvas(n * 2, n * 2);
  const c = _puff.getContext('2d'); const rng = mulberry32(99);
  for (let i = 0; i < 9; i++) {
    const x = n + (rng() - 0.5) * n * 0.7, y = n + (rng() - 0.5) * n * 0.7, r = n * (0.35 + rng() * 0.3);
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.32)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(0, 0, n * 2, n * 2);
  }
  return _puff;
}
let _smoke = null;
function smokeSprite() {
  if (_smoke) return _smoke;
  const n = 64; _smoke = makeCanvas(n * 2, n * 2);
  const c = _smoke.getContext('2d'); const rng = mulberry32(31);
  for (let i = 0; i < 9; i++) {
    const x = n + (rng() - 0.5) * n * 0.7, y = n + (rng() - 0.5) * n * 0.7, r = n * (0.35 + rng() * 0.3);
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(34,24,24,0.42)'); g.addColorStop(0.7, 'rgba(60,34,28,0.18)'); g.addColorStop(1, 'rgba(40,30,30,0)');
    c.fillStyle = g; c.fillRect(0, 0, n * 2, n * 2);
  }
  return _smoke;
}
let _fogBand = null;
function fogBandSprite() {
  if (_fogBand) return _fogBand;
  const W = 512, H = 128; _fogBand = makeCanvas(W, H);
  const c = _fogBand.getContext('2d'); const rng = mulberry32(7);
  for (let i = 0; i < 70; i++) {
    const x = rng() * W, y = H * 0.3 + rng() * H * 0.45, r = 20 + rng() * 45;
    for (let k = -1; k <= 1; k++) { // tileable horizontally
      const g = c.createRadialGradient(x + k * W, y, 0, x + k * W, y, r);
      g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g; c.beginPath(); c.arc(x + k * W, y, r, 0, TAU); c.fill();
    }
  }
  return _fogBand;
}
function glow(ctx, x, y, r, col, a) {
  if (a <= 0.003) return;
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(glowSprite(col), x - r, y - r, r * 2, r * 2);
}
function flick(t, s) {
  const burst = hash1(Math.floor(t * 0.45 + s * 13.1) + s) < 0.22;
  if (burst) return hash1(Math.floor(t * 14 + s * 7)) < 0.45 ? 0.12 : 1;
  return 0.9 + 0.1 * Math.sin(t * 23 + s * 5);
}

// ---------------------------------------------------------------------------
// level table
// ---------------------------------------------------------------------------

const LV = (theme, name, district, tod, weather, variant, ambience) => ({ theme, name, district, tod, weather, variant, ambience });

const LEVELS = [
  null,
  LV('alley', N_('Rust Alley'), N_('Old Kiln Ward'), 'dusk', 'clear', 'red', 'Brick, rust and bad intentions. Nobody calls the cops back here.'),
  LV('market', N_('Lantern Row'), N_('Little Lotus'), 'night', 'rain', 'red', 'Paper lanterns sway over wet stone. The noodle cooks never stop watching.'),
  LV('subway', N_('Line Nine Platform'), N_('Undercity Transit'), 'night', 'clear', 'white', 'Last train already left. The tiles remember every fight.'),
  LV('docks', N_('Saltwater Pier'), N_('Gullhook Harbour'), 'night', 'clear', 'moon', 'Moonlight on black water. One wrong step and you swim with the eels.'),
  LV('court', N_('Blacktop Kings'), N_('Eastside Projects'), 'day', 'clear', 'green', 'Loser buys the whole block a round of sodas.'),
  LV('rooftop', N_('Tar Paper Heights'), N_('Midtown Skyline'), 'dusk', 'clear', 'tank', 'Twelve storeys up, and only a low wall between you and the street.'),
  LV('garage', N_('The Oil Pit'), N_('Lower Deck'), 'night', 'clear', 'pit', 'Bets go in the bucket. Teeth go on the floor.'),
  LV('foundry', N_('Cinder Yard'), N_('Smelter Row'), 'night', 'heat', 'furnace', 'The furnace never sleeps, and neither do the scrappers.'),
  LV('alley', N_('Drizzle Lane'), N_('Old Kiln Ward'), 'night', 'rain', 'grey', 'Rain hisses off the dumpsters. The neon bleeds into the puddles.'),
  LV('casino', N_('Jade Viper Casino'), N_('Gold Mile'), 'night', 'clear', 'casino', 'The house always wins. Tonight the house fights back.'),
  LV('market', N_('Paper Moon Bazaar'), N_('Little Lotus'), 'dusk', 'clear', 'teal', 'Dumpling steam and dusk-pink skies. The vendors have placed their bets.'),
  LV('court', N_('Heatwave Hoops'), N_('Eastside Projects'), 'dusk', 'heat', 'red', 'Asphalt so hot it shimmers. Tempers run hotter.'),
  LV('docks', N_('Fogbell Wharf'), N_('Gullhook Harbour'), 'dawn', 'fog', 'fog', 'A foghorn moans out there. You can barely see your own fists.'),
  LV('subway', N_('Tunnel Rat Junction'), N_('Undercity Transit'), 'night', 'fog', 'green', 'Dust hangs in the air like smoke. Something rumbles deep in the tunnel.'),
  LV('rooftop', N_('Neon Gutter Roof'), N_('Midtown Skyline'), 'night', 'rain', 'billboard', 'Searchlights cut the rain. Every billboard in the city is watching.'),
  LV('garage', N_('Chainlink Colosseum'), N_('Lower Deck'), 'night', 'clear', 'cage', 'Steel cage, sold-out crowd, no referee.'),
  LV('alley', N_('Hangover Alley'), N_('Old Kiln Ward'), 'dawn', 'fog', 'brown', "Morning fog and last night's grudges."),
  LV('foundry', N_('Slag Heap'), N_('Smelter Row'), 'night', 'clear', 'scrap', 'Mountains of scrap and a river of molten iron.'),
  LV('market', N_('Ghost Lantern Market'), N_('Little Lotus'), 'night', 'fog', 'jade', 'They say the lanterns here light themselves.'),
  LV('penthouse', N_('Crown Penthouse'), N_('Gold Mile'), 'night', 'rain', 'crown', "Forty floors above the rain. The boss hates stains on his marble."),
  LV('court', N_('Midnight Court'), N_('Eastside Projects'), 'night', 'clear', 'blue', 'Floodlights buzz. The El rattles overhead every few minutes.'),
  LV('docks', N_('Stormbreak Docks'), N_('Gullhook Harbour'), 'night', 'rain', 'storm', 'Waves slam the pilings. The cranes groan in the wind.'),
  LV('subway', N_('Ghost Train Station'), N_('Undercity Transit'), 'night', 'clear', 'red', "The station closed years ago. The trains didn't get the memo."),
  LV('rooftop', N_('Daybreak Ledge'), N_('Midtown Skyline'), 'dawn', 'clear', 'tank', 'First light over the city. Make it the last thing he sees.'),
  LV('alley', N_('Frostbite Alley'), N_('Old Kiln Ward'), 'night', 'snow', 'grey', 'Snow on the fire escapes, blood on the snow.'),
  LV('garage', N_('Level B3'), N_('Lower Deck'), 'night', 'clear', 'parking', 'Three floors down. The security cams were unplugged on purpose.'),
  LV('market', N_('Snow Lantern Street'), N_('Little Lotus'), 'night', 'snow', 'red', "Snowflakes and red lanterns. Even the cold can't close this market."),
  LV('court', N_('Wet Paint Court'), N_('Eastside Projects'), 'night', 'rain', 'purple', 'Fresh murals, wet asphalt, slippery footing.'),
  LV('docks', N_('Sunset Cargo Yard'), N_('Gullhook Harbour'), 'dusk', 'clear', 'sunset', 'Containers stacked like tombstones against a burning sky.'),
  LV('penthouse', N_('Scarlet Throne'), N_('Gold Mile'), 'dusk', 'clear', 'throne', "The kingpin's throne room. Fire, gold and nowhere to run."),
  LV('subway', N_('Last Call Express'), N_('Undercity Transit'), 'night', 'clear', 'blue', "The express doesn't stop here. Don't stand too close to the edge."),
  LV('rooftop', N_('Whiteout Ledge'), N_('Midtown Skyline'), 'night', 'snow', 'tank', 'Wind howls, snow swirls, the city is a glow beneath the clouds.'),
  LV('alley', N_('Sunbaked Backlot'), N_('Old Kiln Ward'), 'day', 'heat', 'yellow', 'Midday heat, the stink of garbage, and a score to settle.'),
  LV('garage', N_('Bloodhound Ring'), N_('Lower Deck'), 'night', 'fog', 'ring', 'Cigar smoke so thick you can chew it. The crowd wants blood.'),
  LV('market', N_('Dragon Dawn Market'), N_('Little Lotus'), 'dawn', 'rain', 'teal', 'Morning rain over the fish stalls. The dragon dance starts at noon.'),
  LV('court', N_('Frozen Hoops'), N_('Eastside Projects'), 'day', 'snow', 'blue', "Nets frozen stiff. Nobody's here to play ball."),
  LV('docks', N_('Icebreaker Pier'), N_('Gullhook Harbour'), 'night', 'snow', 'ice', 'Ice on the ropes, frost on the containers.'),
  LV('rooftop', N_('High Noon Tower'), N_('Midtown Skyline'), 'day', 'clear', 'billboard', 'Sun overhead, city below, no shadows to hide in.'),
  LV('foundry', N_('Hellmouth Foundry'), N_('Smelter Row'), 'dusk', 'fog', 'hell', 'Smoke, slag and the roar of the blast furnace.'),
  LV('summit', N_('Stormcrown Summit'), N_('The Spire'), 'storm', 'storm', 'megaboss', 'The city burns below. Lightning crowns the final fight.'),
];

const TOD_SKY = {
  night: ['#02030a', '#060a20', '#10173a', '#232752', '#352f5c'],
  dusk: ['#120b30', '#34195a', '#82295e', '#d9583f', '#ffb85e'],
  dawn: ['#15244a', '#475890', '#a986a8', '#f1a385', '#ffdcab'],
  day: ['#2763bd', '#4a8bd8', '#86b9ea', '#c9e1f4', '#e9f1f4'],
  storm: ['#020104', '#0d050a', '#2a0a10', '#5c160f', '#9c3412'],
};
const TOD_FOG = { night: '#1b2139', dusk: '#5d3454', dawn: '#a88a9c', day: '#aac0d4', storm: '#3c140e' };
const TOD_TINT = {
  night: [0.30, 0.34, 0.52], dusk: [0.66, 0.50, 0.58], dawn: [0.80, 0.72, 0.76], day: [1.0, 0.98, 0.95], storm: [0.36, 0.20, 0.22],
};
const NEON = {
  alley: ['#ff2e88', '#2ef2ff', '#ffd23f', '#9b5cff'],
  market: ['#ff3b3b', '#ffcc33', '#33ffaa', '#ff66cc'],
  subway: ['#ffcc00', '#33aaff', '#ff4060', '#e8f0ff'],
  docks: ['#ffb347', '#4fd1ff', '#ff4040', '#b0ff6a'],
  rooftop: ['#ff3fa4', '#7cfffb', '#ffe066', '#7a6cff'],
  garage: ['#ff2a2a', '#30ff70', '#ffffff', '#ffb020'],
  court: ['#ff7a00', '#4dfffa', '#ff2bd6', '#b6ff3b'],
  foundry: ['#ff6a00', '#ffb000', '#ff2a00', '#ffe080'],
  casino: ['#ffcc33', '#ff1744', '#00e5a0', '#ff66ff'],
  penthouse: ['#ffd36b', '#ff3355', '#7a5cff', '#ffffff'],
  summit: ['#ff3a1a', '#ffb020', '#a0c8ff', '#ffffff'],
};
const FLOOR_COL = {
  alley: '#3a3a40', market: '#4a4448', subway: '#8a8478', docks: '#6a5038', rooftop: '#3b3a3c', garage: '#56555a',
  court: '#2e6a4a', foundry: '#3e3a38', casino: '#6a0f1c', penthouse: '#d8d0c4', summit: '#4a4a4e',
};
const INDOOR = { subway: true, garage: true, casino: true };

function buildPalette(lv, n) {
  const rng = mulberry32(n * 31337 + 7);
  const tod = lv.tod;
  let sky = TOD_SKY[tod].slice();
  let fog = TOD_FOG[tod];
  const w = lv.weather;
  if (w === 'rain') { sky = sky.map((c) => hex(mixA(c, tod === 'day' ? '#5a6878' : '#1a2030', 0.45))); fog = hex(mixA(fog, '#2a3242', 0.4)); }
  if (w === 'fog') { fog = hex(mixA(fog, '#d8d8e0', tod === 'night' ? 0.12 : 0.35)); sky = sky.map((c, i) => hex(mixA(c, fog, 0.3 + 0.12 * i))); }
  if (w === 'snow') { sky = sky.map((c) => hex(mixA(c, tod === 'night' ? '#283248' : '#a8b4c8', 0.35))); fog = hex(mixA(fog, '#9aa8c0', 0.3)); }
  if (w === 'heat') { sky = sky.map((c, i) => hex(mixA(c, '#ffa060', 0.06 * i))); fog = hex(mixA(fog, '#e0a070', 0.3)); }
  // per-level tweak so repeated themes never share a palette
  const neonBase = NEON[lv.theme];
  const rot = (n * 3 + Math.floor(rng() * 4)) % neonBase.length;
  const neon = neonBase.slice(rot).concat(neonBase.slice(0, rot));
  const floor = hex(mixA(FLOOR_COL[lv.theme], fog, 0.12 + rng() * 0.08));
  return { sky, accent: neon[0], neon, fog, floor };
}

const _stageCache = new Map();
export function stageForLevel(n) {
  n = clamp(Math.round(Number(n) || 1), 1, LEVEL_COUNT);
  if (_stageCache.has(n)) return _stageCache.get(n);
  const lv = LEVELS[n];
  const slug = lv.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const st = {
    level: n,
    id: `lv${String(n).padStart(2, '0')}-${slug}`,
    name: lv.name,
    district: lv.district,
    theme: lv.theme,
    variant: lv.variant,
    timeOfDay: lv.tod,
    weather: lv.weather,
    boss: n === 40 ? 'megaboss' : n % 10 === 0 ? 'boss' : 'none',
    palette: buildPalette(lv, n),
    ambience: lv.ambience,
  };
  Object.freeze(st.palette.sky); Object.freeze(st.palette.neon); Object.freeze(st.palette);
  Object.freeze(st);
  _stageCache.set(n, st);
  return st;
}

// ---------------------------------------------------------------------------
// generic painters (run once into cached canvases)
// ---------------------------------------------------------------------------

function paintSky(c, W, R, y0, y1, o = {}) {
  const P = R.P, tod = R.S.timeOfDay, wx = R.S.weather;
  const hz = o.horizon || 560;
  const g = c.createLinearGradient(0, Math.min(y0, -60), 0, hz);
  P.sky.forEach((col, i) => g.addColorStop(i / (P.sky.length - 1), col));
  c.fillStyle = g; c.fillRect(0, y0, W, y1 - y0);
  const rng = R.rng(11);
  if ((tod === 'night' || tod === 'storm') && wx !== 'fog') {
    const n = Math.floor(W * (wx === 'clear' ? 0.28 : 0.06));
    for (let i = 0; i < n; i++) {
      const x = rng() * W, y = y0 + rng() * (hz - 160 - y0), a = rng() * rng();
      c.fillStyle = `rgba(255,255,255,${(a * 0.9).toFixed(3)})`;
      const s = rng() < 0.04 ? 1.8 : 0.9; c.fillRect(x, y, s, s);
    }
  }
  const cx = o.celX !== undefined ? o.celX : o.celFrac !== undefined ? W * o.celFrac : W * (0.55 + rng() * 0.3);
  if (o.moon !== false && (tod === 'night' || o.moon)) {
    const r = o.moonR || 26 + rng() * 12;
    paintMoon(c, cx, o.moonY || 70 + rng() * 80, r, o.moonCol || '#f4eedc', o.moonGlow || (wx === 'clear' ? 0.22 : 0.12), o.maria);
  } else if (tod === 'dusk' || tod === 'dawn') {
    paintSun(c, cx, o.sunY || 455, o.sunR || 48, tod === 'dusk' ? '#ff9a4a' : '#ffd890', wx === 'clear' ? 1 : 0.4);
  } else if (tod === 'day' && wx !== 'snow') {
    paintSun(c, cx, 40, 30, '#fffbe8', 0.9);
  }
  const cl = o.clouds !== undefined ? o.clouds : (wx === 'clear' ? 5 : wx === 'heat' ? 2 : 12);
  const ccol = tod === 'night' ? '#283050' : tod === 'dusk' ? '#6a3060' : tod === 'dawn' ? '#9a7a9a' : tod === 'storm' ? '#1a0a0c' : '#e8eef4';
  const clit = tod === 'night' ? '#5a6488' : tod === 'dusk' ? '#ff9a7a' : tod === 'dawn' ? '#ffd0b0' : tod === 'storm' ? '#7a2a18' : '#ffffff';
  paintClouds(c, W, rng, { count: cl, y0: y0 + 40, y1: hz - 150, w: 340, col: wx === 'rain' ? mixA(ccol, '#202530', 0.5) : ccol, lit: clit, alpha: wx === 'rain' ? 0.5 : 0.35 });
}

function paintClouds(c, W, rng, o) {
  for (let i = 0; i < o.count; i++) {
    const cx = rng() * W, cy = o.y0 + rng() * (o.y1 - o.y0), cw = o.w * (0.5 + rng());
    const puffs = 8 + ((rng() * 12) | 0);
    for (let j = 0; j < puffs; j++) {
      const px = cx + (rng() - 0.5) * cw, py = cy + (rng() - 0.5) * cw * 0.1, pr = cw * (0.07 + rng() * 0.1);
      c.save(); c.translate(px, py); c.scale(1.8, 0.55);
      const g = c.createRadialGradient(0, -pr * 0.35, 0, 0, 0, pr);
      g.addColorStop(0, css(o.lit, o.alpha)); g.addColorStop(0.5, css(o.col, o.alpha * 0.7)); g.addColorStop(1, css(o.col, 0));
      c.fillStyle = g; c.fillRect(-pr, -pr, pr * 2, pr * 2); c.restore();
    }
  }
}

function paintMoon(c, x, y, r, col, glowA, maria = 0.1) {
  let g = c.createRadialGradient(x, y, r * 0.9, x, y, r * 6);
  g.addColorStop(0, css(col, glowA)); g.addColorStop(0.35, css(col, glowA * 0.3)); g.addColorStop(1, css(col, 0));
  c.fillStyle = g; c.fillRect(x - r * 6, y - r * 6, r * 12, r * 12);
  g = c.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.1, x, y, r);
  g.addColorStop(0, '#fffef6'); g.addColorStop(0.65, css(col)); g.addColorStop(1, mix(col, '#5a5a6a', 0.35));
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  c.save(); c.beginPath(); c.arc(x, y, r, 0, TAU); c.clip();
  const rng = mulberry32(Math.floor(x * 7 + y));
  for (let i = 0; i < 9; i++) {
    c.fillStyle = `rgba(90,70,90,${(maria * (0.6 + rng())).toFixed(3)})`;
    c.beginPath(); c.ellipse(x + (rng() - 0.5) * r * 1.3, y + (rng() - 0.5) * r * 1.3, r * (0.1 + rng() * 0.25), r * (0.08 + rng() * 0.2), rng() * 3, 0, TAU); c.fill();
  }
  c.restore();
}

function paintSun(c, x, y, r, col, k) {
  let g = c.createRadialGradient(x, y, r * 0.5, x, y, r * 9);
  g.addColorStop(0, css(col, 0.55 * k)); g.addColorStop(0.3, css(col, 0.18 * k)); g.addColorStop(1, css(col, 0));
  c.fillStyle = g; c.fillRect(x - r * 9, y - r * 9, r * 18, r * 18);
  g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, '#fffdf0'); g.addColorStop(0.6, mix(col, '#ffffff', 0.5)); g.addColorStop(1, css(col, 0.9));
  c.globalAlpha = 0.4 + 0.6 * k; c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.globalAlpha = 1;
}

// city skyline silhouettes with windows; returns list of blinking aircraft lights
function paintSkyline(c, W, R, o) {
  const rng = R.rng(o.seed || 21);
  const fog = rgb(R.P.fog);
  const lights = [];
  const bodies = [];
  let x = -30;
  while (x < W + 30) {
    const w = o.wMin + rng() * (o.wMax - o.wMin);
    const h = o.hMin + Math.pow(rng(), o.pow || 1.3) * (o.hMax - o.hMin);
    bodies.push({ x, w, h, r: rng(), r2: rng() });
    x += w * (0.65 + rng() * 0.4) + (rng() < 0.12 ? rng() * (o.gap || 0) : 0);
  }
  const winCols = R.winCols;
  for (const b of bodies) {
    const top = o.base - b.h;
    let col = mixA(o.col, fog, clamp((o.fogAmt || 0) * (0.75 + b.r2 * 0.5), 0, 1));
    if (o.vary) col = mixA(col, mixA(R.litA(o.vary[Math.floor(b.r2 * 997) % o.vary.length]), fog, o.fogAmt || 0), 0.45);
    c.fillStyle = css(col);
    c.fillRect(b.x, top, b.w, b.h + (o.extra || 40));
    if (o.faceLit) { // day: sunlit face gradient
      const g = c.createLinearGradient(b.x, 0, b.x + b.w, 0);
      g.addColorStop(0, 'rgba(255,255,255,0.10)'); g.addColorStop(0.6, 'rgba(255,255,255,0.02)'); g.addColorStop(1, 'rgba(0,0,0,0.10)');
      c.fillStyle = g; c.fillRect(b.x, top, b.w, b.h + (o.extra || 40));
      c.fillStyle = css(col);
    }
    if (b.r < 0.13) {
      c.beginPath(); c.moveTo(b.x + b.w * 0.25, top); c.lineTo(b.x + b.w * 0.5, top - b.h * 0.22); c.lineTo(b.x + b.w * 0.75, top); c.fill();
      c.fillRect(b.x + b.w * 0.5 - 0.8, top - b.h * 0.22 - 26, 1.6, 26);
      lights.push({ x: b.x + b.w * 0.5, y: top - b.h * 0.22 - 26, s: rng() });
    } else if (b.r < 0.33) {
      c.fillRect(b.x + b.w * 0.12, top - b.h * 0.07, b.w * 0.76, b.h * 0.07 + 1);
      c.fillRect(b.x + b.w * 0.3, top - b.h * 0.12, b.w * 0.4, b.h * 0.05 + 1);
    } else if (b.r < 0.5) {
      c.fillRect(b.x + b.w * (0.3 + b.r2 * 0.4), top - 34, 1.6, 34);
      c.fillRect(b.x + b.w * (0.3 + b.r2 * 0.4) - 4, top - 20, 9, 1.4);
      lights.push({ x: b.x + b.w * (0.3 + b.r2 * 0.4) + 0.8, y: top - 34, s: rng() });
    } else if (b.r < 0.6 && o.tanks) {
      const tx = b.x + b.w * (0.2 + b.r2 * 0.5), tw = Math.min(26, b.w * 0.3);
      c.fillRect(tx, top - 14, 1.5, 14); c.fillRect(tx + tw - 1.5, top - 14, 1.5, 14);
      c.fillRect(tx - 1, top - 14 - tw * 0.8, tw + 2, tw * 0.8);
      c.beginPath(); c.moveTo(tx - 2, top - 14 - tw * 0.8); c.lineTo(tx + tw / 2, top - 22 - tw); c.lineTo(tx + tw + 2, top - 14 - tw * 0.8); c.fill();
    }
    if (o.win) {
      const ww = o.winW, wh = o.winH, gx = o.winGX, gy = o.winGY;
      const cols = Math.floor((b.w - 6) / gx), rows = Math.floor((b.h - 12) / gy);
      const ox = b.x + (b.w - cols * gx) / 2 + (gx - ww) / 2;
      const lit = o.litP * (0.2 + rng() * 1.6);
      const style = rng();
      const wcol = winCols[Math.floor(rng() * winCols.length)];
      for (let rr = 0; rr < rows; rr++) {
        const wy = top + 8 + rr * gy;
        if (style < 0.15) { // ribbon windows
          if (rng() < lit * 0.8) { c.fillStyle = css(wcol, 0.25 + rng() * 0.5); c.fillRect(b.x + 3, wy, b.w - 6, wh * 0.7); }
          continue;
        }
        for (let cc = 0; cc < cols; cc++) {
          if (rng() < lit) {
            c.fillStyle = css(rng() < 0.85 ? wcol : winCols[Math.floor(rng() * winCols.length)], 0.3 + rng() * 0.7);
            c.fillRect(ox + cc * gx, wy, ww, wh);
          } else if (o.dayWin) {
            c.fillStyle = o.dayWin; c.fillRect(ox + cc * gx, wy, ww, wh);
          }
        }
      }
    }
    if (o.neon && rng() < o.neon) {
      const nc = R.P.neon[Math.floor(rng() * R.P.neon.length)];
      const nx = b.x + 4 + rng() * (b.w - 10), ny = top + 10 + rng() * Math.min(80, b.h * 0.4);
      c.save(); c.shadowColor = nc; blur(c, 8); c.fillStyle = css(nc, 0.85);
      if (rng() < 0.5) c.fillRect(nx, ny, 3, 20 + rng() * 40); else c.fillRect(nx - 10, ny, 18 + rng() * 20, 3);
      c.restore();
    }
  }
  if (o.baseFog) {
    c.save(); c.globalCompositeOperation = 'source-atop';
    const g = c.createLinearGradient(0, o.base - o.hMax, 0, o.base);
    g.addColorStop(0, css(fog, 0)); g.addColorStop(1, css(fog, o.baseFog));
    c.fillStyle = g; c.fillRect(0, o.base - o.hMax * 1.4, W, o.hMax * 1.4 + (o.extra || 40)); c.restore();
  }
  if (o.baseGlow) {
    c.save(); c.globalCompositeOperation = 'lighter';
    const g = c.createLinearGradient(0, o.base - 160, 0, o.base);
    g.addColorStop(0, css(o.baseGlow, 0)); g.addColorStop(1, css(o.baseGlow, 0.45));
    c.fillStyle = g; c.fillRect(0, o.base - 160, W, 160 + (o.extra || 40)); c.restore();
  }
  return lights;
}

function paintBricks(c, x, y, w, h, base, rng, o = {}) {
  const bh = o.bh || 9, bw = o.bw || 22;
  c.fillStyle = css(mul(base, 0.62)); c.fillRect(x, y, w, h);
  let row = 0;
  for (let yy = y; yy < y + h; yy += bh, row++) {
    const off = (row & 1) ? bw / 2 : 0;
    for (let xx = x - off; xx < x + w; xx += bw) {
      const k = 0.78 + rng() * 0.38;
      c.fillStyle = css(mul(base, k));
      const x0 = Math.max(x, xx + 1), x1 = Math.min(x + w, xx + bw - 1);
      if (x1 > x0) c.fillRect(x0, yy + 1, x1 - x0, bh - 2);
    }
  }
  // grime streaks
  for (let i = 0; i < w / 30; i++) {
    const sx = x + rng() * w, sw = 4 + rng() * 22, sy = y + rng() * h * 0.6;
    const g = c.createLinearGradient(0, sy, 0, sy + 60 + rng() * 140);
    g.addColorStop(0, 'rgba(0,0,0,0.22)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g; c.fillRect(sx, sy, sw, 200);
  }
}

function paintGraffiti(c, R, x, y, w, h, word, cols, rng) {
  c.save();
  c.font = `900 ${h}px ${SIGN_FONT}`; c.textBaseline = 'middle'; c.textAlign = 'left';
  const tw = Math.max(1, c.measureText(word).width);
  c.translate(x, y + h / 2); c.rotate((rng() - 0.5) * 0.12); c.scale(w / tw, 1);
  const letters = word.split('');
  let px = 0; const pos = [];
  for (const L of letters) { pos.push({ L, x: px, r: (rng() - 0.5) * 0.25, y: (rng() - 0.5) * h * 0.15 }); px += c.measureText(L).width * 0.92; }
  const each = (fn) => { for (const p of pos) { c.save(); c.translate(p.x, p.y); c.rotate(p.r); fn(p.L); c.restore(); } };
  c.lineJoin = 'round';
  c.fillStyle = R.lit('#000000');
  c.lineWidth = h * 0.3; c.strokeStyle = R.lit('#0a0a12'); each((L) => c.strokeText(L, 0, 0));
  c.lineWidth = h * 0.14; c.strokeStyle = R.lit(cols[2] || '#ffffff'); each((L) => c.strokeText(L, 0, 0));
  const g = c.createLinearGradient(0, -h / 2, 0, h / 2);
  g.addColorStop(0, R.lit(cols[0])); g.addColorStop(1, R.lit(cols[1]));
  c.fillStyle = g; each((L) => c.fillText(L, 0, 0));
  c.fillStyle = css(mul(R.litA('#ffffff'), 1), 0.35);
  each((L) => { c.save(); c.beginPath(); c.rect(-5, -h * 0.42, h, h * 0.12); c.clip(); c.fillText(L, 0, 0); c.restore(); });
  c.fillStyle = R.lit(cols[1]);
  for (let i = 0; i < letters.length; i++) if (rng() < 0.5) c.fillRect(pos[i].x + rng() * h * 0.4, h * 0.3, 2.5, h * (0.2 + rng() * 0.6));
  c.restore();
}

function paintTag(c, R, x, y, w, col, rng) {
  c.save(); c.strokeStyle = R.lit(col); c.lineWidth = 2.2; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); let px = x, py = y; c.moveTo(px, py);
  const n = 6 + Math.floor(rng() * 6);
  for (let i = 0; i < n; i++) {
    const nx = px + w / n, ny = y + (rng() - 0.5) * 26;
    c.bezierCurveTo(px + (rng() - 0.3) * 20, py - 20 * rng(), nx - 10, ny + 18 * (rng() - 0.5), nx, ny); px = nx; py = ny;
  }
  c.stroke(); c.restore();
}

function neonText(c, text, x, y, size, col, o = {}) {
  c.save();
  c.font = `${o.weight || '900'} ${size}px ${o.font || SIGN_FONT}`;
  c.textAlign = o.align || 'center'; c.textBaseline = 'middle';
  if (o.on === false) { c.fillStyle = css(mixA(col, '#202028', 0.55)); c.fillText(text, x, y); c.restore(); return; }
  c.shadowColor = col; c.fillStyle = col;
  blur(c, size * 0.9); c.globalAlpha = 0.85; c.fillText(text, x, y);
  blur(c, size * 0.3); c.fillText(text, x, y);
  c.shadowBlur = 0; c.globalAlpha = 1; c.fillStyle = mix(col, '#ffffff', 0.65); c.fillText(text, x, y);
  c.restore();
}

// vertical shop sign with stacked letters
function verticalSign(c, R, x, y, w, text, col, on) {
  const n = text.length, lh = w * 0.95, h = n * lh + w * 0.5;
  c.save();
  c.fillStyle = R.lit('#16131a'); c.fillRect(x, y, w, h);
  c.fillStyle = R.lit('#2a2630'); c.fillRect(x - 3, y + h * 0.1, 3, 4); c.fillRect(x - 3, y + h * 0.9, 3, 4);
  if (on) { c.shadowColor = col; blur(c, 10); }
  c.strokeStyle = on ? mix(col, '#ffffff', 0.3) : mix(col, '#222', 0.6); c.lineWidth = 2;
  c.strokeRect(x + 3, y + 3, w - 6, h - 6); c.shadowBlur = 0;
  for (let i = 0; i < n; i++) neonText(c, text[i], x + w / 2, y + w * 0.25 + lh * (i + 0.5), w * 0.62, col, { on });
  c.restore();
  return h;
}

function boxSign(c, R, x, y, w, h, text, bg, fg, lit) {
  c.save();
  const g = c.createLinearGradient(0, y, 0, y + h);
  if (lit) { g.addColorStop(0, mix(bg, '#ffffff', 0.25)); g.addColorStop(1, css(bg)); c.shadowColor = bg; blur(c, 18); }
  else { g.addColorStop(0, R.lit(bg)); g.addColorStop(1, R.lit(mul(bg, 0.7))); }
  c.fillStyle = g; c.fillRect(x, y, w, h); c.shadowBlur = 0;
  c.strokeStyle = R.lit('#1a1a1e'); c.lineWidth = 2; c.strokeRect(x, y, w, h);
  c.font = `900 ${h * 0.62}px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillStyle = lit ? fg : R.lit(fg);
  const tw = c.measureText(text).width;
  c.save(); c.translate(x + w / 2, y + h / 2 + 1); if (tw > w * 0.9) c.scale(w * 0.9 / tw, 1); c.fillText(text, 0, 0); c.restore();
  c.restore();
}

function lightPool(c, x, y, rx, ry, col, a) {
  c.save(); c.globalCompositeOperation = 'lighter'; c.translate(x, y); c.scale(1, ry / rx);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, rx);
  g.addColorStop(0, css(col, a)); g.addColorStop(0.5, css(col, a * 0.35)); g.addColorStop(1, css(col, 0));
  c.fillStyle = g; c.fillRect(-rx, -rx, rx * 2, rx * 2); c.restore();
}

function lightCone(c, x, y, wTop, wBot, len, col, a) {
  c.save(); c.globalCompositeOperation = 'lighter';
  const g = c.createLinearGradient(0, y, 0, y + len);
  g.addColorStop(0, css(col, a)); g.addColorStop(1, css(col, 0));
  c.fillStyle = g; c.beginPath();
  c.moveTo(x - wTop / 2, y); c.lineTo(x + wTop / 2, y); c.lineTo(x + wBot / 2, y + len); c.lineTo(x - wBot / 2, y + len); c.closePath(); c.fill();
  c.restore();
}

function chainLink(c, R, x0, x1, top, bot, o = {}) {
  const col = o.col || R.lit('#9aa0a8');
  c.save();
  c.beginPath(); c.rect(x0, top, x1 - x0, bot - top); c.clip();
  c.strokeStyle = css(rgb(col), 0.38); c.lineWidth = 0.9;
  const sp = o.sp || 13, h = bot - top;
  c.beginPath();
  for (let x = x0 - h; x < x1 + h; x += sp) { c.moveTo(x, top); c.lineTo(x + h, bot); c.moveTo(x + h, top); c.lineTo(x, bot); }
  c.stroke();
  c.restore();
  c.fillStyle = R.lit('#5a5e66');
  c.fillRect(x0, top - 3, x1 - x0, 5);
  c.fillStyle = R.lit('#8a9098'); c.fillRect(x0, top - 3, x1 - x0, 1.5);
  for (let x = x0; x <= x1; x += o.post || 300) {
    c.fillStyle = R.lit('#4a4e56'); c.fillRect(x - 3, top - 6, 6, bot - top + 6);
    c.fillStyle = R.lit('#9aa0a8'); c.fillRect(x - 3, top - 6, 1.5, bot - top + 6);
  }
  if (o.barbed) {
    c.strokeStyle = R.lit('#7a7e86'); c.lineWidth = 1.2; c.beginPath();
    for (let x = x0; x < x1; x += 10) { c.moveTo(x, top - 10); c.arc(x + 5, top - 10, 5, Math.PI, 0); }
    c.stroke();
  }
}

function paintPerson(c, x, base, s, col, rng) { // static silhouette (for baking)
  c.fillStyle = col; c.beginPath();
  c.ellipse(x, base - 74 * s, 8.5 * s, 10 * s, 0, 0, TAU);
  c.moveTo(x - 15 * s, base);
  c.lineTo(x - 15 * s, base - 50 * s); c.quadraticCurveTo(x - 15 * s, base - 62 * s, x - 6 * s, base - 63 * s);
  c.lineTo(x + 6 * s, base - 63 * s); c.quadraticCurveTo(x + 15 * s, base - 62 * s, x + 15 * s, base - 50 * s);
  c.lineTo(x + 15 * s, base); c.fill();
  if (rng && rng() < 0.3) c.fillRect(x - 10 * s, base - 86 * s, 20 * s, 5 * s);
}

// ---------------------------------------------------------------------------
// crowd (dynamic, cheap vector)
// ---------------------------------------------------------------------------

function makeCrowd(rng, o) {
  const people = [];
  let x = o.x0;
  while (x < o.x1) {
    let skip = false;
    if (o.gaps) for (const g of o.gaps) if (x > g[0] && x < g[1]) skip = true;
    if (!skip) people.push({
      x: x + (rng() - 0.5) * 6, sc: o.scale * (0.82 + rng() * 0.32), ph: rng() * TAU, sp: 2.2 + rng() * 2.6,
      hat: rng(), arm: rng(), bulk: 0.85 + rng() * 0.45, phone: rng() < 0.18, fan: rng() < 0.35,
    });
    x += o.spacing * (0.55 + rng() * 0.8);
  }
  return Object.assign({ people }, o);
}

function crowdTop(R, i, k = 0.78) {
  const cols = R.P.neon.filter((c) => { const v = rgb(c); return v[0] + v[1] + v[2] < 640; });
  return mix(cols[i % cols.length] || '#804060', '#0c0a10', k);
}

function drawCrowd(ctx, cr, t, ex) {
  const ps = cr.people, base = cr.base;
  if (!cr._grad || cr._gctx !== ctx) {
    const g = ctx.createLinearGradient(0, base - 110 * cr.scale, 0, base);
    g.addColorStop(0, cr.top); g.addColorStop(1, cr.col);
    cr._grad = g; cr._gctx = ctx;
  }
  const exk = 1 + ex * 1.8;
  ctx.fillStyle = cr._grad;
  ctx.beginPath();
  const arms = [];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i], s = p.sc;
    const b = Math.abs(Math.sin(t * p.sp * (0.5 + ex) + p.ph));
    const y = base - b * (1.2 + ex * 9 * (p.fan ? 1.3 : 0.6)) * s;
    const bw = 15 * p.bulk * s, x = p.x;
    ctx.moveTo(x - bw, base + 4);
    ctx.lineTo(x - bw, y - 48 * s);
    ctx.quadraticCurveTo(x - bw, y - 61 * s, x - 6 * s, y - 62 * s);
    ctx.lineTo(x + 6 * s, y - 62 * s);
    ctx.quadraticCurveTo(x + bw, y - 61 * s, x + bw, y - 48 * s);
    ctx.lineTo(x + bw, base + 4); ctx.closePath();
    const hx = x + Math.sin(t * 1.3 + p.ph) * 1.5 * s;
    ctx.moveTo(hx + 8.5 * s, y - 74 * s); ctx.arc(hx, y - 74 * s, 8.5 * s, 0, TAU);
    if (p.hat < 0.18) { ctx.rect(hx - 9 * s, y - 86 * s, 18 * s, 6 * s); ctx.rect(hx - 4 * s, y - 86 * s, 14 * s, 3 * s); }
    else if (p.hat < 0.32) { ctx.moveTo(hx - 10 * s, y - 72 * s); ctx.quadraticCurveTo(hx, y - 96 * s, hx + 10 * s, y - 72 * s); ctx.closePath(); }
    const cheer = ex > 0.15 ? (p.arm < 0.35 + ex * 0.65) : (p.arm < 0.12 && Math.sin(t * 0.7 + p.ph * 3) > 0.6);
    arms.push(p, x, y, cheer ? 1 : 0, b);
  }
  ctx.fill();
  // arms
  ctx.strokeStyle = cr._grad; ctx.lineCap = 'round'; ctx.lineWidth = 6.5 * cr.scale;
  ctx.beginPath();
  for (let i = 0; i < arms.length; i += 5) {
    const p = arms[i], x = arms[i + 1], y = arms[i + 2], up = arms[i + 3], b = arms[i + 4], s = p.sc;
    const bw = 13 * p.bulk * s;
    if (up) {
      const wv = Math.sin(t * 6 * exk + p.ph) * 7 * s;
      ctx.moveTo(x - bw, y - 55 * s); ctx.lineTo(x - bw - 8 * s + wv, y - 110 * s - b * 6 * s);
      if (p.arm < 0.6 || ex > 0.6) { ctx.moveTo(x + bw, y - 55 * s); ctx.lineTo(x + bw + 8 * s - wv, y - 110 * s - b * 6 * s); }
    } else {
      ctx.moveTo(x - bw, y - 55 * s); ctx.lineTo(x - bw - 3 * s, y - 22 * s);
      ctx.moveTo(x + bw, y - 55 * s); ctx.lineTo(x + bw + 3 * s, y - 22 * s);
    }
  }
  ctx.stroke();
  // rim light on heads
  if (cr.rim) {
    ctx.strokeStyle = cr.rim; ctx.lineWidth = 1.6 * cr.scale; ctx.beginPath();
    const a0 = cr.rimSide < 0 ? Math.PI * 1.05 : Math.PI * 1.55, a1 = a0 + 1.3;
    for (let i = 0; i < arms.length; i += 5) {
      const p = arms[i], s = p.sc, hx = arms[i + 1] + Math.sin(t * 1.3 + p.ph) * 1.5 * s, y = arms[i + 2];
      ctx.moveTo(hx + Math.cos(a0) * 8.5 * s, y - 74 * s + Math.sin(a0) * 8.5 * s);
      ctx.arc(hx, y - 74 * s, 8.5 * s, a0, a1);
    }
    ctx.stroke();
  }
  // phone screens / camera flashes
  if (cr.phones !== false) {
    ctx.fillStyle = 'rgba(200,230,255,0.9)';
    for (let i = 0; i < arms.length; i += 5) {
      const p = arms[i];
      if (!p.phone || !arms[i + 3]) continue;
      const s = p.sc, x = arms[i + 1], y = arms[i + 2];
      ctx.fillRect(x - 13 * p.bulk * s - 12 * s, y - 120 * s, 5 * s, 8 * s);
    }
    if (ex > 0.25) {
      ctx.globalCompositeOperation = 'lighter';
      for (let k = 0; k < 4; k++) {
        const hsh = hash1(Math.floor(t * 9) * 7 + k * 13 + cr.x0);
        if (hsh > ex * 0.8) continue;
        const p = ps[Math.floor(hash1(hsh * 91 + k) * ps.length)];
        if (p) glow(ctx, p.x, base - 120 * p.sc, 26 * p.sc, '#ffffff', 0.9);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
  }
}

// ---------------------------------------------------------------------------
// floor helpers
// ---------------------------------------------------------------------------

function floorGeom(R, W, H) {
  const top = R.T.floorTop, vy = R.T.vy, k = FLOOR_Y - vy;
  const Y = (d) => vy + k * (ZP / (ZP - d)) - top;                 // depth (toward camera +) -> texture y
  const S = (ty) => (ty + top - vy) / k;                           // texture y -> horizontal scale
  const D = (ty) => ZP - ZP / S(ty);                               // texture y -> depth
  return { W, H, top, Y, S, D, X: (wx) => wx - U0, dFar: D(0), dNear: D(H) };
}

function speckle(c, G, rng, n, light, dark, sizeX = 2, sizeY = 1) {
  c.fillStyle = light; c.beginPath();
  for (let i = 0; i < n; i++) c.rect(rng() * G.W, rng() * G.H, 0.6 + rng() * sizeX, 0.5 + rng() * sizeY);
  c.fill();
  c.fillStyle = dark; c.beginPath();
  for (let i = 0; i < n; i++) c.rect(rng() * G.W, rng() * G.H, 0.6 + rng() * sizeX, 0.5 + rng() * sizeY);
  c.fill();
}

function floorCracks(c, G, rng, n, col) {
  c.strokeStyle = col; c.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    let x = rng() * G.W, y = rng() * G.H, a = rng() * TAU;
    c.lineWidth = 0.6 + rng() * 1.2; c.beginPath(); c.moveTo(x, y);
    const segs = 6 + rng() * 14;
    for (let j = 0; j < segs; j++) {
      a += (rng() - 0.5) * 1.2; const l = 4 + rng() * 12;
      x += Math.cos(a) * l; y += Math.sin(a) * l * 0.35 * G.S(y); c.lineTo(x, y);
      if (rng() < 0.15) { c.moveTo(x, y); }
    }
    c.stroke();
  }
}

function floorPuddles(c, G, R, rng, n, o = {}) {
  const sky = R.P.sky, neon = R.P.neon;
  for (let i = 0; i < n; i++) {
    const wx = (o.x0 !== undefined ? o.x0 : -300) + rng() * ((o.x1 || 2300) - (o.x0 !== undefined ? o.x0 : -300));
    const d = G.dFar + 20 + rng() * (G.dNear - G.dFar - 30);
    const ty = G.Y(d), s = G.S(ty);
    const r = (18 + rng() * 60);
    const col = mixA(sky[Math.min(sky.length - 1, 2 + Math.floor(rng() * 2))], neon[Math.floor(rng() * neon.length)], (0.25 + rng() * 0.3) * (o.neonMix === undefined ? 1 : o.neonMix));
    const pa = o.alpha || 1;
    c.save(); c.translate(G.X(wx), ty); c.scale(1, 0.22 * s);
    for (let k = 0; k < 3; k++) {
      const ox = (rng() - 0.5) * r, oy = (rng() - 0.5) * r * 0.5, rr = r * (0.5 + rng() * 0.5);
      const g = c.createRadialGradient(ox, oy, 0, ox, oy, rr);
      g.addColorStop(0, css(col, 0.55 * pa)); g.addColorStop(0.75, css(mul(col, 0.6), 0.5 * pa)); g.addColorStop(1, css(col, 0));
      c.fillStyle = g; c.beginPath(); c.arc(ox, oy, rr, 0, TAU); c.fill();
    }
    c.restore();
  }
}

// ---------------------------------------------------------------------------
// shared dynamic helpers
// ---------------------------------------------------------------------------

function drawSteam(ctx, vents, t, ex, dark) {
  const sp = dark ? smokeSprite() : puffSprite();
  for (const v of vents) {
    const n = v.n || 7;
    for (let i = 0; i < n; i++) {
      const age = fract(t * (v.rate || 0.28) + i / n + v.s);
      const x = v.x + Math.sin(age * 5 + v.s * 9 + t * 0.7) * 8 + age * (v.drift || 25);
      const y = v.y - age * (v.h || 150);
      const r = (v.r || 14) + age * (v.grow || 60);
      const a = Math.sin(age * Math.PI) * (v.a || 0.35);
      ctx.globalAlpha = a; ctx.drawImage(sp, x - r, y - r, r * 2, r * 2);
    }
  }
  ctx.globalAlpha = 1;
}

function drawWinFlicker(ctx, list, t) {
  for (const w of list) {
    const v = hash1(Math.floor(t * w.sp + w.s * 50) + w.s * 100);
    if (v < 0.35) { ctx.fillStyle = w.dark; ctx.fillRect(w.x, w.y, w.w, w.h); }
    else if (v > 0.85) { ctx.fillStyle = w.col; ctx.fillRect(w.x, w.y, w.w, w.h); }
  }
}

function drawBlinkers(ctx, lights, t, col, r = 9, rate = 1) {
  ctx.globalCompositeOperation = 'lighter';
  for (const L of lights) {
    const on = fract(t * 0.6 * rate + L.s) < 0.32;
    if (!on) continue;
    glow(ctx, L.x, L.y, r, col, 0.9);
    ctx.globalAlpha = 1; ctx.fillStyle = '#ffffff'; ctx.fillRect(L.x - 0.8, L.y - 0.8, 1.6, 1.6);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

function drawFlame(ctx, x, y, size, t, seed, col1 = '#ff6a10', col2 = '#ffd060') {
  ctx.globalCompositeOperation = 'lighter';
  glow(ctx, x, y - size * 0.6, size * 2.2, col1, 0.35 + 0.1 * Math.sin(t * 13 + seed));
  for (let i = 0; i < 5; i++) {
    const ph = t * (5 + i) + seed * 7 + i * 2.1;
    const fx = x + Math.sin(ph) * size * 0.18 + (i - 2) * size * 0.12;
    const h = size * (0.9 + 0.35 * Math.sin(ph * 1.7)) * (1 - Math.abs(i - 2) * 0.18);
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = i === 2 ? col2 : col1;
    ctx.beginPath();
    ctx.moveTo(fx - size * 0.22, y);
    ctx.quadraticCurveTo(fx - size * 0.25, y - h * 0.55, fx + Math.sin(ph * 1.3) * size * 0.12, y - h);
    ctx.quadraticCurveTo(fx + size * 0.25, y - h * 0.55, fx + size * 0.22, y);
    ctx.closePath(); ctx.fill();
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

function drawSparks(ctx, emitters, t, ex) {
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (const e of emitters) {
    const n = Math.round((e.n || 14) * (1 + ex));
    ctx.strokeStyle = e.col || '#ffc060'; ctx.lineWidth = e.w || 1.6;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const life = e.life || 1.1;
      const burst = Math.floor((t + i * 0.137) / life);
      const age = ((t + i * 0.137) % life) / life;
      const h1 = hash1(burst * 31 + i * 7 + e.s * 100), h2 = hash1(burst * 17 + i * 3 + e.s * 50);
      if (e.on && e.on(t, burst) === false) continue;
      const vx = (h1 - 0.5) * (e.spread || 260) + (e.dir || 0), vy = -(e.up || 160) * (0.4 + h2);
      const tt = age * life;
      const x = e.x + vx * tt, y = e.y + vy * tt + 420 * tt * tt;
      const dx = vx * 0.022, dy = (vy + 840 * tt) * 0.022;
      ctx.moveTo(x, y); ctx.lineTo(x - dx, y - dy);
    }
    ctx.globalAlpha = 0.9; ctx.stroke();
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

function drawEmbers(ctx, view, t, n, col, R) {
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = col;
  const W = view.w + 100;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const h1 = hash1(i * 3.7 + 1), h2 = hash1(i * 9.1 + 2), h3 = hash1(i * 1.3 + 5);
    const sp = 30 + h2 * 60;
    const y = 760 - fract(t * sp / 800 + h1) * 820;
    const x = ((h3 * W + Math.sin(t * (0.8 + h1) + i) * 30 + t * 20 - view.camX * 0.9) % W + W) % W - 50;
    const s = 1 + h1 * 2.2;
    ctx.rect(x, y, s, s);
  }
  ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

function drawSearchlights(ctx, beams, t, col, ex) {
  ctx.globalCompositeOperation = 'lighter';
  for (const b of beams) {
    const a = b.a0 + Math.sin(t * b.sp + b.ph) * b.amp;
    const len = b.len, w = b.w;
    ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(a);
    if (!b._g || b._gctx !== ctx) {
      const g = ctx.createLinearGradient(0, 0, 0, -len);
      g.addColorStop(0, css(col, 0.22)); g.addColorStop(1, css(col, 0)); b._g = g; b._gctx = ctx;
    }
    ctx.fillStyle = b._g; ctx.beginPath(); ctx.moveTo(-4, 0); ctx.lineTo(4, 0); ctx.lineTo(w, -len); ctx.lineTo(-w, -len); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-over';
}

function drawHelicopter(ctx, x, y, t, dir, R, beam) {
  ctx.save(); ctx.translate(x, y); ctx.scale(dir, 1);
  if (beam) {
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createLinearGradient(0, 0, 0, 520);
    g.addColorStop(0, 'rgba(230,240,255,0.28)'); g.addColorStop(1, 'rgba(230,240,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); const sw = Math.sin(t * 0.7) * 120;
    ctx.moveTo(-3, 6); ctx.lineTo(3, 6); ctx.lineTo(70 + sw, 520); ctx.lineTo(-70 + sw, 520); ctx.closePath(); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.fillStyle = R.lit('#0c0c12', 0.6);
  ctx.beginPath(); ctx.ellipse(0, 0, 22, 9, 0, 0, TAU); ctx.fill();
  ctx.fillRect(-48, -3, 30, 3.5); ctx.fillRect(-50, -10, 3, 10);
  ctx.fillRect(-10, 9, 26, 1.6);
  const r = Math.abs(Math.cos(t * 40)) * 34;
  ctx.fillRect(-r, -11, r * 2, 1.4);
  ctx.globalCompositeOperation = 'lighter';
  if (fract(t * 1.2) < 0.3) glow(ctx, -48, -10, 8, '#ff3030', 1);
  if (fract(t * 1.2 + 0.5) < 0.2) glow(ctx, 12, 2, 6, '#ffffff', 1);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}

function makeTrainCar(R, len, h, o) {
  const rs = R.rsNear;
  const cv = makeCanvas(len * rs, h * rs);
  const c = cv.getContext('2d'); c.scale(rs, rs); const prev = CUR_RS; CUR_RS = rs;
  const rng = R.rng(o.seed || 77);
  const body = o.body || '#8a9098';
  let g = c.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, R.lit(mul(body, 1.25))); g.addColorStop(0.45, R.lit(body)); g.addColorStop(1, R.lit(mul(body, 0.5)));
  c.fillStyle = g;
  c.beginPath(); c.moveTo(6, h * 0.88); c.lineTo(6, 16); c.quadraticCurveTo(8, 4, 24, 4); c.lineTo(len - 24, 4); c.quadraticCurveTo(len - 8, 4, len - 6, 16); c.lineTo(len - 6, h * 0.88); c.closePath(); c.fill();
  // ribs
  c.fillStyle = 'rgba(0,0,0,0.12)';
  for (let x = 14; x < len - 10; x += 7) c.fillRect(x, h * 0.62, 2, h * 0.24);
  // stripe
  c.fillStyle = o.stripe; c.fillRect(6, h * 0.56, len - 12, h * 0.05);
  // windows
  const wy = h * 0.18, wh = h * 0.3;
  const doorW = h * 0.32;
  const doors = [len * 0.22, len * 0.72];
  for (let x = 20; x < len - 40; x += 48) {
    if (doors.some((d) => Math.abs(x + 18 - d) < doorW)) continue;
    const ig = c.createLinearGradient(0, wy, 0, wy + wh);
    ig.addColorStop(0, o.interior); ig.addColorStop(1, mix(o.interior, '#000000', 0.35));
    c.fillStyle = ig; c.fillRect(x, wy, 36, wh);
    if (rng() < 0.55) { // passenger
      c.fillStyle = 'rgba(10,10,20,0.75)';
      const px = x + 8 + rng() * 20;
      c.beginPath(); c.arc(px, wy + wh * 0.45, 5, 0, TAU); c.fill(); c.fillRect(px - 8, wy + wh * 0.62, 16, wh * 0.4);
    }
    c.fillStyle = 'rgba(255,255,255,0.18)'; c.fillRect(x, wy, 36, 2);
    c.strokeStyle = R.lit('#30343a'); c.lineWidth = 2; c.strokeRect(x, wy, 36, wh);
  }
  for (const d of doors) {
    c.fillStyle = R.lit(mul(body, 0.8)); c.fillRect(d - doorW / 2, h * 0.12, doorW, h * 0.74);
    c.strokeStyle = R.lit('#202428'); c.lineWidth = 1.5; c.strokeRect(d - doorW / 2, h * 0.12, doorW, h * 0.74);
    c.beginPath(); c.moveTo(d, h * 0.12); c.lineTo(d, h * 0.86); c.stroke();
    c.fillStyle = o.interior; c.fillRect(d - doorW / 2 + 4, h * 0.2, doorW / 2 - 7, h * 0.22); c.fillRect(d + 3, h * 0.2, doorW / 2 - 7, h * 0.22);
  }
  if (o.graffiti) paintGraffiti(c, R, len * 0.32, h * 0.6, len * 0.3, h * 0.24, pick(rng, ['ZOOM', 'NOX', 'KRASH', 'VYBE']), [R.P.neon[0], R.P.neon[1], '#ffffff'], rng);
  // undercarriage
  c.fillStyle = R.lit('#121216'); c.fillRect(10, h * 0.88, len - 20, h * 0.12);
  for (const bx of [len * 0.15, len * 0.85]) {
    c.fillStyle = R.lit('#1c1c22'); c.fillRect(bx - 34, h * 0.86, 68, h * 0.1);
    c.fillStyle = R.lit('#2a2a30');
    c.beginPath(); c.arc(bx - 18, h * 0.95, 7, 0, TAU); c.arc(bx + 18, h * 0.95, 7, 0, TAU); c.fill();
  }
  CUR_RS = prev;
  return cv;
}

// ---------------------------------------------------------------------------
// THEMES
// ---------------------------------------------------------------------------
// Each theme: floorTop, vy, layers(R) -> [{f,y0,y1,cap,paint(c,W,R,L),after(ctx,view,R,t,L)}],
// floor(c,R,G), front(ctx,view,R,t), props:[types], reflect, light/rim.

function skyLayer(o = {}) {
  return { id: 'sky', f: o.f || 0.05, y0: -150, y1: o.y1 || 560, cap: 1.25, paint: (c, W, R) => paintSky(c, W, R, -150, o.y1 || 560, o), after: o.after };
}

// ---------- ALLEY ----------
const BRICKS = { red: '#7a3a2c', grey: '#5c5a62', brown: '#6a4a36', yellow: '#8a6a3a' };
const GRAFFITI_WORDS = ['HOODZ', 'KRUSH', 'BLOK', 'RAGE', 'NOX', 'VANDL', 'ZERO', 'SK8', 'KAOS', 'DOPE', 'RIOT', 'FURY', 'GRIM', 'BOOM'];
const SHOP_WORDS = ['BAR', 'PAWN', 'TATTOO', 'LIQUOR', 'OPEN', 'HOTEL', 'GRILL', 'POOL', 'ARCADE', 'CHECKS', 'DINER', 'GOLD'];

function paintFireEscape(c, R, x, w, yTop, yBot, step) {
  const col = R.lit('#26262c'), hi = R.lit('#5a5a64');
  for (let y = yTop; y < yBot; y += step) {
    c.fillStyle = col; c.fillRect(x, y, w, 4);
    c.fillStyle = hi; c.fillRect(x, y, w, 1);
    c.fillStyle = col; c.fillRect(x, y - 26, w, 1.6);
    for (let xx = x; xx <= x + w; xx += 7) c.fillRect(xx, y - 26, 1.2, 26);
    c.fillRect(x - 1, y - 26, 2.5, 30); c.fillRect(x + w - 1.5, y - 26, 2.5, 30);
    if (y + step < yBot) {
      c.strokeStyle = col; c.lineWidth = 2.2; c.beginPath();
      const lx = x + w * 0.15, rx = x + w * 0.6;
      c.moveTo(lx, y + 4); c.lineTo(rx, y + step); c.moveTo(lx + 8, y + 4); c.lineTo(rx + 8, y + step); c.stroke();
      c.lineWidth = 1; c.beginPath();
      for (let k = 1; k < 9; k++) { const tt = k / 9; c.moveTo(lx + (rx - lx) * tt, y + 4 + (step - 4) * tt); c.lineTo(lx + 8 + (rx - lx) * tt, y + 4 + (step - 4) * tt); }
      c.stroke();
    }
    // bracket
    c.strokeStyle = col; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x, y + 4); c.lineTo(x + 18, y + 22); c.moveTo(x + w, y + 4); c.lineTo(x + w - 18, y + 22); c.stroke();
  }
}

function paintDumpster(c, R, x, base, w, col) {
  const h = w * 0.5;
  const g = c.createLinearGradient(0, base - h, 0, base);
  g.addColorStop(0, R.lit(mul(col, 1.1))); g.addColorStop(1, R.lit(mul(col, 0.55)));
  c.fillStyle = g;
  c.beginPath(); c.moveTo(x, base - 8); c.lineTo(x + 6, base - h); c.lineTo(x + w - 6, base - h); c.lineTo(x + w, base - 8); c.closePath(); c.fill();
  c.fillStyle = R.lit(mul(col, 0.75)); c.fillRect(x + 2, base - h - 7, w - 4, 8);
  c.fillStyle = 'rgba(0,0,0,0.25)';
  for (let k = 1; k < 4; k++) c.fillRect(x + (w / 4) * k, base - h + 10, 2, h - 20);
  c.fillStyle = R.lit('#111114');
  c.beginPath(); c.arc(x + 12, base - 4, 5, 0, TAU); c.arc(x + w - 12, base - 4, 5, 0, TAU); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.08)'; c.fillRect(x + 6, base - h, w - 12, 2);
}

function paintBags(c, R, x, base, n, rng) {
  for (let i = 0; i < n; i++) {
    const bx = x + i * 16 + rng() * 8, r = 10 + rng() * 9;
    const g = c.createRadialGradient(bx - r * 0.3, base - r * 1.3, 1, bx, base - r * 0.8, r * 1.2);
    g.addColorStop(0, R.lit('#3a3a44')); g.addColorStop(1, R.lit('#0c0c10'));
    c.fillStyle = g; c.beginPath(); c.ellipse(bx, base - r * 0.8, r, r * 0.85, 0, 0, TAU); c.fill();
    c.fillRect(bx - 2, base - r * 1.75, 4, 5);
  }
}

function paintLampFixture(c, R, x, y, col, lightsOn) {
  c.fillStyle = R.lit('#1c1c20');
  c.fillRect(x - 2, y - 18, 4, 18); c.fillRect(x - 2, y - 18, 22, 3);
  c.beginPath(); c.moveTo(x + 8, y - 12); c.lineTo(x + 30, y - 12); c.lineTo(x + 26, y - 4); c.lineTo(x + 12, y - 4); c.closePath(); c.fill();
  if (lightsOn) {
    lightCone(c, x + 19, y - 4, 16, 160, 150, col, 0.16);
    lightPool(c, x + 19, y - 6, 70, 70, col, 0.35);
  }
}

function alleyNear(c, W, R, L) {
  const rng = R.rng(31), top = R.T.floorTop, base = top + 6, night = R.amb < 0.6;
  const brick = BRICKS[R.S.variant] || BRICKS.red;
  const lampsOn = R.amb < 0.75;
  R.st.vents = []; R.st.lamps = []; R.st.wins = [];
  let x = -40;
  const facades = [];
  while (x < W + 40) {
    const w = 280 + rng() * 340;
    const gap = rng() < 0.5 ? 70 + rng() * 130 : 0;
    facades.push({ x, w, top: -100 + rng() * 240 });
    x += w + gap;
  }
  for (const f of facades) {
    const fb = mixA(brick, ['#6a6a70', '#7a4030', '#5a4838'][Math.floor(rng() * 3)], rng() * 0.4);
    paintBricks(c, f.x, f.top, f.w, top + 40 - f.top, R.litA(fb), rng);
    // cornice
    if (f.top > -90) {
      c.fillStyle = R.lit('#6c6860'); c.fillRect(f.x - 6, f.top - 10, f.w + 12, 12);
      c.fillStyle = R.lit('#8c887e'); c.fillRect(f.x - 6, f.top - 10, f.w + 12, 2);
      c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(f.x - 6, f.top + 2, f.w + 12, 5);
    }
    // windows
    const cols = Math.max(1, Math.floor(f.w / 105));
    const span = f.w / cols;
    for (let wy = f.top + 40; wy < 330; wy += 115) {
      for (let k = 0; k < cols; k++) {
        const wx = f.x + span * k + span / 2 - 24, ww = 48, wh = 70;
        if (wy + wh < f.top + 20) continue;
        c.fillStyle = R.lit('#8a8478'); c.fillRect(wx - 5, wy - 6, ww + 10, 7); c.fillRect(wx - 4, wy + wh, ww + 8, 6);
        const lit = rng() < (night ? 0.38 : 0.08);
        const wcol = pick(rng, R.winCols);
        const g = c.createLinearGradient(0, wy, 0, wy + wh);
        if (lit) { g.addColorStop(0, mix(wcol, '#ffffff', 0.2)); g.addColorStop(1, mix(wcol, '#402010', 0.4)); }
        else { g.addColorStop(0, R.lit(mixA(R.P.sky[2], '#202830', 0.5))); g.addColorStop(1, R.lit('#0a0c12')); }
        c.fillStyle = g; c.fillRect(wx, wy, ww, wh);
        if (lit) {
          c.fillStyle = 'rgba(40,20,10,0.25)';
          for (let b = 0; b < (rng() < 0.5 ? 7 : 0); b++) c.fillRect(wx, wy + b * 6, ww, 3);
          if (rng() < 0.3) { c.fillStyle = 'rgba(20,10,10,0.7)'; c.beginPath(); c.arc(wx + 14 + rng() * 20, wy + 34, 7, 0, TAU); c.fill(); c.fillRect(wx + 6 + rng() * 20, wy + 42, 22, 30); }
          c.save(); c.globalCompositeOperation = 'lighter'; lightPool(c, wx + ww / 2, wy + wh / 2, 60, 60, wcol, 0.12); c.restore();
          if (rng() < 0.4) R.st.wins.push({ x: wx, y: wy, w: ww, h: wh, s: rng(), sp: 0.5 + rng(), col: css(wcol, 0.35), dark: 'rgba(5,6,12,0.75)' });
        } else {
          c.fillStyle = 'rgba(255,255,255,0.06)'; c.beginPath(); c.moveTo(wx, wy + wh * 0.6); c.lineTo(wx + ww * 0.6, wy); c.lineTo(wx + ww * 0.8, wy); c.lineTo(wx, wy + wh * 0.9); c.fill();
        }
        c.fillStyle = R.lit('#3a3630'); c.fillRect(wx + ww / 2 - 1.5, wy, 3, wh); c.fillRect(wx, wy + wh / 2 - 1.5, ww, 3);
        if (rng() < 0.18) { // AC unit
          c.fillStyle = R.lit('#9a9a92'); c.fillRect(wx + 6, wy + wh - 18, 34, 20);
          c.fillStyle = R.lit('#5a5a56'); for (let q = 0; q < 5; q++) c.fillRect(wx + 9 + q * 6, wy + wh - 14, 3, 13);
          R.st.vents.push({ x: wx + 23, y: wy + wh - 18, s: rng(), h: 60, r: 6, grow: 18, a: 0.12, rate: 0.5 });
        }
      }
    }
    // fire escape
    if (rng() < 0.6 && f.w > 300) {
      const fx = f.x + 30 + rng() * (f.w - 230);
      paintFireEscape(c, R, fx, 170, Math.max(f.top + 115, 40), 360, 115);
    }
    // drainpipe
    const px = f.x + (rng() < 0.5 ? 10 : f.w - 18);
    c.fillStyle = R.lit('#3c3c40'); c.fillRect(px, f.top, 7, base - f.top);
    c.fillStyle = R.lit('#6a6a70'); c.fillRect(px + 1, f.top, 1.5, base - f.top);
    for (let y = f.top + 60; y < base; y += 90) { c.fillStyle = R.lit('#2a2a2e'); c.fillRect(px - 2, y, 11, 4); }
    // ground floor: door or shutter
    const dx = f.x + 40 + rng() * (f.w - 180);
    if (rng() < 0.55) {
      c.fillStyle = R.lit('#5a5650'); c.fillRect(dx - 6, base - 132, 76, 132);
      const dg = c.createLinearGradient(dx, 0, dx + 64, 0);
      const dcol = pick(rng, ['#2c4a3a', '#4a2a2a', '#2a3448', '#3a3a3e']);
      dg.addColorStop(0, R.lit(mul(dcol, 1.2))); dg.addColorStop(1, R.lit(mul(dcol, 0.7)));
      c.fillStyle = dg; c.fillRect(dx, base - 124, 64, 124);
      c.fillStyle = R.lit('#a0a098'); c.fillRect(dx + 52, base - 66, 6, 3);
      c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(dx + 6, base - 116, 52, 40);
      const lc = pick(rng, ['#ffd08a', '#ffe8b8', '#b8e0ff']);
      paintLampFixture(c, R, dx + 32, base - 144, lc, lampsOn);
      R.st.lamps.push({ x: dx + 51, y: base - 150, col: lc, s: rng() });
      if (rng() < 0.5) boxSign(c, R, dx - 4, base - 186, 72, 22, pick(rng, ['NO EXIT', 'DELIVERIES', 'STAFF', 'KEEP OUT']), '#d8d0b0', '#802018', false);
    } else {
      const sw = 120;
      c.fillStyle = R.lit('#3a3a3e'); c.fillRect(dx - 6, base - 128, sw + 12, 128);
      const sg = c.createLinearGradient(0, base - 120, 0, base);
      sg.addColorStop(0, R.lit('#8a8c90')); sg.addColorStop(1, R.lit('#54565c'));
      c.fillStyle = sg; c.fillRect(dx, base - 120, sw, 120);
      c.fillStyle = 'rgba(0,0,0,0.22)'; for (let y = base - 118; y < base; y += 6) c.fillRect(dx, y, sw, 1.5);
      paintTag(c, R, dx + 10, base - 60, sw - 20, pick(rng, R.P.neon), rng);
    }
    // graffiti piece
    if (rng() < 0.75) {
      const gw = 160 + rng() * 140, gx = f.x + rng() * Math.max(10, f.w - gw);
      paintGraffiti(c, R, gx, base - 120 - rng() * 60, gw, 50 + rng() * 25, pick(rng, GRAFFITI_WORDS), [pick(rng, R.P.neon), pick(rng, ['#ffffff', '#ffe040', '#40ffa0', '#ff60d0']), pick(rng, ['#ffffff', '#202020', '#ffd000'])], rng);
    }
    for (let i = 0; i < 3; i++) paintTag(c, R, f.x + rng() * f.w, base - 20 - rng() * 140, 40 + rng() * 60, pick(rng, ['#ffffff', '#ff4080', '#40c0ff', '#e0e040']), rng);
    // projecting sign
    if (rng() < 0.7) {
      const sx = f.x + 20 + rng() * (f.w - 60), sy = 190 + rng() * 120;
      const col = pick(rng, R.P.neon);
      c.fillStyle = R.lit('#202024'); c.fillRect(sx - 14, sy + 8, 14, 3);
      verticalSign(c, R, sx, sy, 34, pick(rng, SHOP_WORDS), col, R.neonOn);
      if (R.neonOn) R.st.neon.push({ x: sx + 17, y: sy + 60, col, s: rng() });
    }
    // edge shading for depth
    const eg = c.createLinearGradient(f.x, 0, f.x + 40, 0);
    eg.addColorStop(0, 'rgba(0,0,0,0.5)'); eg.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = eg; c.fillRect(f.x, f.top, 40, base - f.top);
    const eg2 = c.createLinearGradient(f.x + f.w - 40, 0, f.x + f.w, 0);
    eg2.addColorStop(0, 'rgba(0,0,0,0)'); eg2.addColorStop(1, 'rgba(0,0,0,0.5)');
    c.fillStyle = eg2; c.fillRect(f.x + f.w - 40, f.top, 40, base - f.top);
    // ground grime
    const gg = c.createLinearGradient(0, base - 60, 0, base);
    gg.addColorStop(0, 'rgba(0,0,0,0)'); gg.addColorStop(1, 'rgba(0,0,0,0.45)');
    c.fillStyle = gg; c.fillRect(f.x, base - 60, f.w, 100);
  }
  // street-level props
  for (let px = 40 + rng() * 200; px < W - 60; px += 260 + rng() * 380) {
    const r = rng();
    if (r < 0.4) { paintDumpster(c, R, px, base + 2, 110 + rng() * 30, pick(rng, ['#2a5a3a', '#2a4a6a', '#6a5a2a', '#5a2a2a'])); paintBags(c, R, px + 110, base + 2, 2 + Math.floor(rng() * 3), rng); }
    else if (r < 0.65) { // steam vent pipe
      c.fillStyle = R.lit('#4a4a50'); c.fillRect(px, base - 40, 14, 42); c.fillRect(px - 4, base - 44, 22, 8);
      R.st.vents.push({ x: px + 7, y: base - 46, s: rng(), h: 220, r: 12, grow: 70, a: 0.3 });
    } else if (r < 0.85) { // crates / boxes
      for (let k = 0; k < 3; k++) {
        const bw = 34 + rng() * 26, bh = bw * (0.6 + rng() * 0.3);
        c.fillStyle = R.lit(pick(rng, ['#8a6a44', '#9a7a50', '#6a5034'])); c.fillRect(px + k * 30, base - bh - (k === 2 ? 40 : 0), bw, bh);
        c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(px + k * 30, base - bh - (k === 2 ? 40 : 0) + bh * 0.45, bw, 3);
      }
    } else {
      paintBags(c, R, px, base + 2, 3 + Math.floor(rng() * 3), rng);
    }
  }
}

function alleyMid(c, W, R) {
  const rng = R.rng(41), top = R.T.floorTop, fog = R.P.fog;
  let x = -20;
  R.st.midWins = [];
  while (x < W + 20) {
    const w = 140 + rng() * 200, h = 220 + rng() * 300, y = top - h;
    const col = mixA(R.litA(mixA(BRICKS[R.S.variant] || BRICKS.red, '#3a3a48', 0.5 + rng() * 0.3)), fog, 0.28);
    c.fillStyle = css(col); c.fillRect(x, y, w, h + 30);
    c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(x, y, w, 6);
    for (let wy = y + 22; wy < top - 40; wy += 46) {
      for (let wx = x + 12; wx < x + w - 24; wx += 34) {
        if (rng() < (R.amb < 0.6 ? 0.3 : 0.05)) {
          const wc = pick(rng, R.winCols);
          c.fillStyle = css(wc, 0.7); c.fillRect(wx, wy, 16, 24);
          if (rng() < 0.12) R.st.midWins.push({ x: wx, y: wy, w: 16, h: 24, s: rng(), sp: 0.4 + rng(), col: css(wc, 0.8), dark: css(col) });
        } else { c.fillStyle = css(mul(col, 0.6)); c.fillRect(wx, wy, 16, 24); }
      }
    }
    if (rng() < 0.4) paintFireEscape(c, R, x + 20, Math.min(110, w - 40), y + 80, top - 60, 92);
    if (rng() < 0.3) { // rooftop water tank
      const tx = x + w * 0.3; c.fillStyle = css(mul(col, 0.8));
      c.fillRect(tx, y - 20, 2, 20); c.fillRect(tx + 34, y - 20, 2, 20); c.fillRect(tx - 2, y - 58, 40, 40);
      c.beginPath(); c.moveTo(tx - 4, y - 58); c.lineTo(tx + 18, y - 76); c.lineTo(tx + 40, y - 58); c.fill();
    }
    x += w + (rng() < 0.3 ? 30 : -10);
  }
  const g = c.createLinearGradient(0, 150, 0, top);
  g.addColorStop(0, css(fog, 0)); g.addColorStop(1, css(fog, 0.35));
  c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = g; c.fillRect(0, 0, W, top + 40); c.restore();
}

function floorAsphalt(c, R, G, o = {}) {
  const rng = R.rng(901);
  const base = R.litA(o.base || R.P.floor);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  // patches
  for (let i = 0; i < 40; i++) {
    c.fillStyle = css(mul(base, 0.85 + rng() * 0.3), 0.6);
    const x = rng() * G.W, y = rng() * G.H, w = 60 + rng() * 200, h = (10 + rng() * 30) * G.S(y);
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + w, y + h * 0.2); c.lineTo(x + w * 0.9, y + h); c.lineTo(x + w * 0.1, y + h * 0.8); c.fill();
  }
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.012), 'rgba(255,255,255,0.07)', 'rgba(0,0,0,0.18)');
  floorCracks(c, G, rng, 70, 'rgba(0,0,0,0.45)');
  if (o.lines) {
    c.fillStyle = css(R.litA(o.lines), 0.55);
    for (let wx = -1000; wx < 3000; wx += 70) { c.fillRect(G.X(wx), G.Y(-60), 30, 3 * G.S(G.Y(-60))); }
  }
  // manholes
  for (let i = 0; i < 3; i++) {
    const wx = 100 + rng() * 1800, d = G.dFar + 40 + rng() * 200, y = G.Y(d), s = G.S(y);
    c.save(); c.translate(G.X(wx), y); c.scale(1, 0.24 * s);
    c.fillStyle = R.lit('#202024'); c.beginPath(); c.arc(0, 0, 34, 0, TAU); c.fill();
    c.strokeStyle = R.lit('#46464c'); c.lineWidth = 3; c.stroke();
    c.lineWidth = 1.5; c.beginPath(); for (let k = -24; k <= 24; k += 8) { c.moveTo(k, -30); c.lineTo(k, 30); } c.stroke();
    c.restore();
  }
  // oil stains
  for (let i = 0; i < 14; i++) {
    const wx = rng() * G.W, y = rng() * G.H, r = 10 + rng() * 40;
    c.save(); c.translate(wx, y); c.scale(1, 0.25 * G.S(y));
    c.fillStyle = 'rgba(0,0,0,0.28)'; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fill(); c.restore();
  }
  if (o.wet) floorPuddles(c, G, R, rng, o.puddles || 26);
}

function alleyFloor(c, R, G) {
  floorAsphalt(c, R, G, { wet: R.S.weather === 'rain' || R.S.weather === 'snow', puddles: R.S.weather === 'rain' ? 30 : 8 });
  if (R.S.weather !== 'rain') floorPuddles(c, G, R, R.rng(5), 5);
  // lamp light pools at the back
  if (R.amb < 0.75) for (const L of R.st.lamps) lightPool(c, G.X(L.x + 40), G.Y(G.dFar + 30), 140, 30, L.col, 0.3);
}

function alleyAfterNear(ctx, view, R, t) {
  drawSteam(ctx, R.st.vents, t, R.excite);
  if (R.amb < 0.75) {
    ctx.globalCompositeOperation = 'lighter';
    for (const L of R.st.lamps) { const f = flick(t, L.s * 10); glow(ctx, L.x, L.y + 8, 46, L.col, 0.55 * f); }
    for (const N of R.st.neon) { const f = flick(t * 0.8, N.s * 20 + 3); glow(ctx, N.x, N.y, 80, N.col, 0.18 * f); }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }
  drawWinFlicker(ctx, R.st.wins, t);
}

const THEME_ALLEY = {
  floorTop: 538, vy: 250, reflect: 0.06,
  layers: (R) => [
    skyLayer(),
    { id: 'far', f: 0.2, y0: 80, y1: 560, cap: 1.5, paint: (c, W, R) => { R.st.farLights = paintSkyline(c, W, R, { base: 545, hMin: 90, hMax: 320, wMin: 40, wMax: 110, col: R.litA('#20222e'), fogAmt: 0.55, win: true, winW: 2, winH: 3, winGX: 6, winGY: 8, litP: R.amb < 0.6 ? 0.25 : 0.02, baseFog: 0.4, seed: 21 }); },
      after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.farLights, t, '#ff3030', 7) },
    { id: 'mid', f: 0.5, y0: -40, y1: 575, cap: 2, paint: alleyMid, after: (ctx, v, R, t) => drawWinFlicker(ctx, R.st.midWins, t) },
    { id: 'near', f: 0.85, y0: -110, y1: 582, cap: 2.5, paint: alleyNear, after: alleyAfterNear },
  ],
  floor: alleyFloor,
  props: ['pole', 'bin', 'fence', 'bags'],
  lightDir: { x: -0.55, y: -0.83 },
};

// ---------- MARKET ----------
const MARKET_SIGNS = ['NOODLE', 'DUMPLING', 'HOT POT', 'TEA HOUSE', 'KARAOKE', 'MAHJONG', 'HERBS', 'JADE', 'LUCKY 8', 'GOLDEN CARP', 'BAO', 'RAMEN', 'PHO', 'LOTUS', 'DRAGON'];
const MARKET_VSIGNS = ['NOODLE', 'TEA', 'LUCKY', 'HOTEL', 'JADE', 'BAO', 'FISH', 'KOI', 'PHO', 'SPA'];

function marketMid(c, W, R) {
  const rng = R.rng(51), top = R.T.floorTop, fog = R.P.fog;
  const facCols = ['#6a3a3a', '#3a5a5a', '#6a5a40', '#4a4a5a', '#5a3a4a', '#3a4a3a'];
  R.st.midWins = [];
  let x = -30;
  while (x < W + 30) {
    const w = 170 + rng() * 140, floors = 3 + Math.floor(rng() * 3), fh = 92, h = floors * fh + 30, y = top - h;
    const col = mixA(R.litA(pick(rng, facCols)), fog, 0.18);
    c.fillStyle = css(col); c.fillRect(x, y, w, h + 40);
    // roof: tiled eave sometimes
    if (rng() < 0.45) {
      c.fillStyle = R.lit('#2a2224'); c.beginPath();
      c.moveTo(x - 14, y + 4); c.quadraticCurveTo(x + w / 2, y - 6, x + w + 14, y + 4); c.lineTo(x + w + 22, y - 6); c.lineTo(x + w - 10, y - 20); c.lineTo(x + 10, y - 20); c.lineTo(x - 22, y - 6); c.closePath(); c.fill();
    } else { c.fillStyle = css(mul(col, 0.7)); c.fillRect(x - 3, y - 6, w + 6, 8); }
    for (let f = 0; f < floors - 1; f++) {
      const fy = y + 20 + f * fh;
      const nwin = Math.max(2, Math.floor(w / 60));
      for (let k = 0; k < nwin; k++) {
        const wx = x + 14 + k * ((w - 28) / nwin), ww = (w - 28) / nwin - 14;
        const lit = rng() < (R.amb < 0.6 ? 0.55 : 0.12);
        const wc = pick(rng, R.winCols);
        c.fillStyle = lit ? css(wc, 0.85) : css(mul(col, 0.45)); c.fillRect(wx, fy + 10, ww, 46);
        if (lit) {
          c.fillStyle = 'rgba(60,20,10,0.25)'; c.fillRect(wx, fy + 10, ww, 10);
          if (rng() < 0.15) R.st.midWins.push({ x: wx, y: fy + 10, w: ww, h: 46, s: rng(), sp: 0.3 + rng(), col: css(wc, 0.9), dark: css(mul(col, 0.45)) });
        }
        c.fillStyle = css(mul(col, 0.35)); c.fillRect(wx + ww / 2 - 1, fy + 10, 2, 46);
      }
      // balcony
      if (rng() < 0.55) {
        c.fillStyle = css(mul(col, 0.55)); c.fillRect(x + 6, fy + 58, w - 12, 5);
        c.fillStyle = css(mul(col, 0.4)); for (let bx = x + 8; bx < x + w - 8; bx += 6) c.fillRect(bx, fy + 40, 1.4, 18);
        c.fillRect(x + 6, fy + 40, w - 12, 2);
        if (rng() < 0.5) { // laundry
          c.strokeStyle = css(mul(col, 0.4)); c.lineWidth = 0.8; c.beginPath(); c.moveTo(x + 10, fy + 26); c.quadraticCurveTo(x + w / 2, fy + 34, x + w - 10, fy + 26); c.stroke();
          for (let lx = x + 20; lx < x + w - 20; lx += 14 + rng() * 10) { c.fillStyle = R.lit(pick(rng, ['#c84040', '#e0e0d0', '#4060c0', '#e0c040', '#60a060'])); c.fillRect(lx, fy + 29 + Math.sin(lx) * 2, 8 + rng() * 6, 10 + rng() * 10); }
        }
        if (rng() < 0.4) { c.fillStyle = R.lit('#8a8a84'); c.fillRect(x + w - 44, fy + 44, 30, 18); }
      }
    }
    // vertical neon sign
    if (rng() < 0.75) {
      const col2 = pick(rng, R.P.neon), sx = x + (rng() < 0.5 ? 6 : w - 46);
      verticalSign(c, R, sx, y + 30 + rng() * 40, 40, pick(rng, MARKET_VSIGNS), col2, R.neonOn);
    }
    // shopfront
    const sy = top - 100;
    const shop = c.createLinearGradient(0, sy, 0, top);
    const warm = R.amb < 0.7;
    shop.addColorStop(0, warm ? '#ffcf80' : R.lit('#403830')); shop.addColorStop(1, warm ? '#a05a20' : R.lit('#201a18'));
    c.fillStyle = shop; c.fillRect(x + 10, sy, w - 20, 100);
    c.fillStyle = 'rgba(30,15,10,0.55)'; for (let sx2 = x + 16; sx2 < x + w - 20; sx2 += 22) c.fillRect(sx2, sy + 20 + (sx2 % 3) * 10, 16, 6);
    boxSign(c, R, x + 12, sy - 34, w - 24, 28, pick(rng, MARKET_SIGNS), pick(rng, ['#c01818', '#1a6a4a', '#d8a020', '#202020']), pick(rng, ['#ffe070', '#ffffff', '#ff4040']), R.neonOn && rng() < 0.6);
    x += w + 2;
  }
  c.save(); c.globalCompositeOperation = 'source-atop';
  const g = c.createLinearGradient(0, 0, 0, top);
  g.addColorStop(0, css(fog, 0.25)); g.addColorStop(1, css(fog, 0.05)); c.fillStyle = g; c.fillRect(0, -40, W, top + 80); c.restore();
}

function paintAwning(c, R, x, y, w, col1, col2) {
  const d = 34;
  for (let i = 0; i < w / 20; i++) {
    c.fillStyle = R.lit(i % 2 ? col1 : col2);
    c.beginPath(); c.moveTo(x + i * 20, y); c.lineTo(x + i * 20 + 20, y); c.lineTo(x + i * 20 + 24, y + d); c.lineTo(x + i * 20 + 4, y + d); c.closePath(); c.fill();
    c.beginPath(); c.arc(x + i * 20 + 14, y + d, 10, 0, Math.PI); c.fill();
  }
  c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(x, y, w + 4, 4);
}

function marketNear(c, W, R) {
  const rng = R.rng(61), top = R.T.floorTop, base = top + 8;
  R.st.strings = []; R.st.vents = []; R.st.bulbs = [];
  const warm = R.amb < 0.75;
  let x = 20 + rng() * 120;
  while (x < W - 100) {
    const w = 180 + rng() * 120;
    const ay = 360 + rng() * 40;
    // posts
    c.fillStyle = R.lit('#2a2420'); c.fillRect(x, ay, 5, base - ay); c.fillRect(x + w, ay, 5, base - ay);
    paintAwning(c, R, x - 8, ay - 4, w + 12, pick(rng, ['#c02020', '#20705a', '#d09020', '#2040a0']), '#e8e0d0');
    // table & goods
    const ty = base - 60;
    c.fillStyle = R.lit('#5a3a24'); c.fillRect(x - 4, ty, w + 12, 10);
    c.fillStyle = R.lit('#3a2416'); c.fillRect(x, ty + 10, w + 4, base - ty - 10);
    for (let gx = x + 6; gx < x + w - 6; gx += 26) {
      const gc = pick(rng, ['#e04020', '#f0a020', '#60b030', '#e0d040', '#c03080', '#f07040']);
      c.fillStyle = R.lit('#7a5434'); c.fillRect(gx - 2, ty - 10, 24, 10);
      for (let k = 0; k < 7; k++) { c.fillStyle = R.lit(mul(gc, 0.8 + rng() * 0.4)); c.beginPath(); c.arc(gx + 3 + rng() * 16, ty - 10 - rng() * 8, 4 + rng() * 2, 0, TAU); c.fill(); }
    }
    // bulbs under awning
    if (warm) {
      for (let bx = x + 20; bx < x + w; bx += 50) {
        c.fillStyle = R.lit('#202020'); c.fillRect(bx, ay + 30, 1, 22);
        lightPool(c, bx, ay + 56, 70, 50, '#ffc070', 0.35);
        c.fillStyle = '#fff0c0'; c.beginPath(); c.arc(bx, ay + 56, 3, 0, TAU); c.fill();
        R.st.bulbs.push({ x: bx, y: ay + 56, s: rng() });
      }
      lightCone(c, x + w / 2, ay + 40, w * 0.8, w * 1.1, base - ay - 40, '#ffb060', 0.08);
    }
    if (rng() < 0.6) R.st.vents.push({ x: x + w * 0.3 + rng() * w * 0.4, y: ty - 14, s: rng(), h: 180, r: 10, grow: 60, a: 0.28, rate: 0.22 });
    // boxes stacked beside
    for (let k = 0; k < 2 + rng() * 3; k++) {
      const bw = 30 + rng() * 20; c.fillStyle = R.lit(pick(rng, ['#9a7a50', '#6a8aa0', '#a06040']));
      c.fillRect(x + w + 12 + (k % 2) * 6, base - (k + 1) * 26, bw, 26);
      c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(x + w + 12 + (k % 2) * 6, base - (k + 1) * 26, bw, 3);
    }
    x += w + 150 + rng() * 220;
  }
  // big banner signs on poles high up
  const slot = (W - 200) / 3;
  for (let i = 0; i < 3; i++) {
    const sw = 180 + rng() * 100, sx = 60 + i * slot + rng() * Math.max(10, slot - sw - 40), sy = 30 + rng() * 110;
    const col = pick(rng, R.P.neon);
    c.fillStyle = R.lit('#18161a'); c.fillRect(sx, sy - 60, 4, 60); c.fillRect(sx + sw - 4, sy - 60, 4, 60);
    c.fillStyle = R.lit('#121014'); c.fillRect(sx - 6, sy, sw + 12, 62);
    c.save(); if (R.neonOn) { c.shadowColor = col; blur(c, 14); } c.strokeStyle = R.neonOn ? mix(col, '#fff', 0.4) : R.lit(col); c.lineWidth = 3; c.strokeRect(sx - 2, sy + 4, sw + 4, 54); c.restore();
    neonText(c, pick(rng, MARKET_SIGNS), sx + sw / 2, sy + 32, 34, col, { on: R.neonOn });
    if (R.neonOn) R.st.neon.push({ x: sx + sw / 2, y: sy + 32, col, s: rng(), big: 1 });
  }
  // lantern strings (dynamic) anchor positions
  for (let sx = -100 + rng() * 80; sx < W; sx += 320 + rng() * 200) {
    const len = 380 + rng() * 260;
    R.st.strings.push({ x0: sx, y0: 150 + rng() * 80, x1: sx + len, y1: 150 + rng() * 80, sag: 50 + rng() * 40, n: Math.floor(len / 70), s: rng() });
  }
}

function lanternSprite(R) {
  if (R._lantern) return R._lantern;
  const rs = R.rsNear, w = 40, h = 56;
  const cv = makeCanvas(w * rs, h * rs); const c = cv.getContext('2d'); c.scale(rs, rs);
  const lit = R.amb < 0.8;
  const g = c.createRadialGradient(w / 2 - 4, h / 2 - 4, 2, w / 2, h / 2, 18);
  if (lit) { g.addColorStop(0, '#fff0a0'); g.addColorStop(0.4, '#ff6030'); g.addColorStop(1, '#a01010'); }
  else { g.addColorStop(0, R.lit('#ff6040')); g.addColorStop(1, R.lit('#901010')); }
  c.fillStyle = R.lit('#2a1a10'); c.fillRect(w / 2 - 7, 6, 14, 5); c.fillRect(w / 2 - 7, h - 12, 14, 5);
  c.fillStyle = g; c.beginPath(); c.ellipse(w / 2, h / 2, 16, 19, 0, 0, TAU); c.fill();
  c.strokeStyle = 'rgba(80,10,0,0.45)'; c.lineWidth = 1;
  for (let k = -2; k <= 2; k++) { c.beginPath(); c.ellipse(w / 2, h / 2, Math.abs(k) * 5 + 0.5, 19, 0, 0, TAU); c.stroke(); }
  c.fillStyle = '#e0a020'; c.fillRect(w / 2 - 1, h - 7, 2, 7);
  R._lantern = cv; R._lanternW = w; R._lanternH = h;
  return cv;
}

function drawLanternStrings(ctx, R, t) {
  const sp = lanternSprite(R), lw = R._lanternW, lh = R._lanternH;
  const lit = R.amb < 0.8;
  const wind = R.S.weather === 'rain' || R.S.weather === 'snow' ? 1.6 : 1;
  ctx.strokeStyle = 'rgba(20,14,10,0.9)'; ctx.lineWidth = 1.2;
  for (const s of R.st.strings) {
    const sway = Math.sin(t * 0.9 + s.s * 7) * 6 * wind;
    const cx = (s.x0 + s.x1) / 2 + sway, cy = Math.max(s.y0, s.y1) + s.sag;
    ctx.beginPath(); ctx.moveTo(s.x0, s.y0); ctx.quadraticCurveTo(cx, cy + s.sag * 0.6, s.x1, s.y1); ctx.stroke();
  }
  for (const s of R.st.strings) {
    const sway = Math.sin(t * 0.9 + s.s * 7) * 6 * wind;
    const cx = (s.x0 + s.x1) / 2 + sway, cy = Math.max(s.y0, s.y1) + s.sag * 1.6;
    for (let i = 1; i < s.n; i++) {
      const u = i / s.n, iu = 1 - u;
      const x = iu * iu * s.x0 + 2 * iu * u * cx + u * u * s.x1;
      const y = iu * iu * s.y0 + 2 * iu * u * cy + u * u * s.y1;
      const a = Math.sin(t * 1.7 * wind + i * 0.9 + s.s * 10) * 0.12 * wind;
      if (lit) { ctx.globalCompositeOperation = 'lighter'; glow(ctx, x, y + 28, 46, '#ff5020', 0.32 + 0.05 * Math.sin(t * 3 + i)); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
      ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.drawImage(sp, -lw / 2, 0, lw, lh); ctx.restore();
    }
  }
}

function marketAfterNear(ctx, view, R, t) {
  drawSteam(ctx, R.st.vents, t, R.excite);
  ctx.globalCompositeOperation = 'lighter';
  for (const N of R.st.neon) glow(ctx, N.x, N.y, N.big ? 150 : 70, N.col, 0.16 * flick(t * 0.7, N.s * 30));
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  drawLanternStrings(ctx, R, t);
  if (R.st.crowd) for (const cr of R.st.crowd) drawCrowd(ctx, cr, t, R.excite);
}

function marketFloor(c, R, G) {
  const rng = R.rng(902);
  const base = R.litA(R.P.floor);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  // stone pavers in perspective
  let row = 0;
  for (let d = G.dFar; d < G.dNear + 30; d += 26, row++) {
    const y0 = G.Y(d), y1 = G.Y(d + 26);
    const off = (row % 2) * 24;
    for (let wx = U0 + off; wx < U1; wx += 48) {
      c.fillStyle = css(mul(base, 0.8 + rng() * 0.4));
      c.fillRect(G.X(wx) + 1, y0 + 0.5, 46, Math.max(0.5, y1 - y0 - 1));
    }
  }
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.006), 'rgba(255,255,255,0.06)', 'rgba(0,0,0,0.15)');
  floorCracks(c, G, rng, 30, 'rgba(0,0,0,0.35)');
  const wet = R.S.weather === 'rain' || R.S.weather === 'snow';
  floorPuddles(c, G, R, rng, wet ? 34 : 10);
  // drain gutter along the back
  c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, G.Y(G.dFar + 12), G.W, 3);
  if (R.amb < 0.75) for (let i = 0; i < 18; i++) lightPool(c, G.X(-200 + i * 140 + rng() * 60), G.Y(G.dFar + 25), 120, 24, '#ffa050', 0.22);
}

const THEME_MARKET = {
  floorTop: 546, vy: 255, reflect: 0.1,
  layers: (R) => [
    skyLayer({ clouds: R.S.weather === 'clear' ? 4 : 10 }),
    { id: 'far', f: 0.18, y0: 60, y1: 560, cap: 1.5, paint: (c, W, R) => { R.st.farLights = paintSkyline(c, W, R, { base: 548, hMin: 120, hMax: 380, wMin: 30, wMax: 90, col: R.litA('#221a2a'), fogAmt: 0.45, win: true, winW: 2, winH: 3, winGX: 5, winGY: 7, litP: R.amb < 0.6 ? 0.3 : 0.03, baseFog: 0.45, neon: R.neonOn ? 0.5 : 0, seed: 22 }); },
      after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.farLights, t, '#ff3030', 7) },
    { id: 'mid', f: 0.5, y0: -60, y1: 580, cap: 2, paint: marketMid, after: (ctx, v, R, t) => drawWinFlicker(ctx, R.st.midWins, t) },
    { id: 'near', f: 0.85, y0: -40, y1: 586, cap: 2.5, paint: (c, W, R) => {
      marketNear(c, W, R);
      const rng = R.rng(66);
      const night = R.amb < 0.6;
      R.st.crowd = [makeCrowd(rng, { x0: -40, x1: W + 40, base: R.T.floorTop + 14, scale: 1.25, spacing: 120, gaps: [[W * 0.3, W * 0.7]], col: R.lit('#0a0810'), top: night ? crowdTop(R, 0, 0.75) : R.lit('#2a2630'), rim: css(R.P.neon[1], 0.55), rimSide: -1, phones: true })];
    }, after: marketAfterNear },
  ],
  floor: marketFloor,
  props: ['pole', 'crate', 'bin', 'bags'],
  lightDir: { x: 0.35, y: -0.94 },
};

// ---------- SUBWAY ----------
const SUBWAY_TILE = { white: '#d8d4c4', green: '#5a8a6a', red: '#a04a3a', blue: '#4a6a9a' };
const STATIONS = { white: 'KILN STREET', green: 'RATCATCHER JCT', red: 'OLD MERCY', blue: 'EXPRESS HALL' };
const ADS = [['FIZZO', 'TASTE THE BUZZ'], ['KARATE NIGHTS', 'NOW SHOWING'], ['VOTE NOBODY', 'HE WONT LIE'], ['MEGA NOODLE', 'ONLY 2 BUCKS'], ['LAWYER UP', 'CALL 555 0199'], ['ROLLER DERBY', 'FRIDAY 9PM']];

function subwayWall(c, W, R) {
  const rng = R.rng(71), top = R.T.floorTop;
  const tile = SUBWAY_TILE[R.S.variant] || SUBWAY_TILE.white;
  const lamp = R.S.variant === 'red' ? '#ffb080' : R.S.variant === 'green' ? '#d0ffd0' : '#f0f4ff';
  // ceiling
  let g = c.createLinearGradient(0, -100, 0, 110);
  g.addColorStop(0, R.lit('#08080a')); g.addColorStop(1, R.lit('#202024'));
  c.fillStyle = g; c.fillRect(0, -100, W, 210);
  for (let x = 0; x < W; x += 140) { c.fillStyle = R.lit('#18181c'); c.fillRect(x, -100, 26, 210); c.fillStyle = R.lit('#2c2c30'); c.fillRect(x, -100, 3, 210); }
  // tiled wall 110..440
  const wt = 110, wb = 440;
  const tb = R.litA(tile, 1.25);
  c.fillStyle = css(mul(tb, 0.6)); c.fillRect(0, wt, W, wb - wt);
  for (let y = wt; y < wb; y += 12) for (let x = (Math.floor(y / 12) % 2) * 12; x < W; x += 24) {
    c.fillStyle = css(mul(tb, 0.82 + rng() * 0.22)); c.fillRect(x + 1, y + 1, 22, 10);
  }
  // trim bands
  const tc = R.S.variant === 'white' ? '#2a5a8a' : R.S.variant === 'green' ? '#c8b060' : R.S.variant === 'red' ? '#202020' : '#e8c040';
  c.fillStyle = R.lit(tc, 1.2); c.fillRect(0, 150, W, 14); c.fillRect(0, 400, W, 10);
  // grime gradient
  g = c.createLinearGradient(0, wt, 0, wb);
  g.addColorStop(0, 'rgba(0,0,0,0.35)'); g.addColorStop(0.5, 'rgba(0,0,0,0.05)'); g.addColorStop(1, 'rgba(20,10,0,0.4)');
  c.fillStyle = g; c.fillRect(0, wt, W, wb - wt);
  for (let i = 0; i < W / 40; i++) { const sx = rng() * W; const sg = c.createLinearGradient(0, 300, 0, 440); sg.addColorStop(0, 'rgba(30,20,0,0)'); sg.addColorStop(1, 'rgba(30,20,0,0.3)'); c.fillStyle = sg; c.fillRect(sx, 300, 6 + rng() * 30, 140); }
  // station name plaques + ads
  let k = 0;
  for (let x = 60 + rng() * 100; x < W - 200; x += 330, k++) {
    if (k % 2 === 0) {
      c.fillStyle = R.lit('#101012'); c.fillRect(x, 190, 250, 60);
      c.strokeStyle = R.lit('#c8c8c0'); c.lineWidth = 2; c.strokeRect(x + 4, 194, 242, 52);
      c.fillStyle = R.lit('#f0f0e8'); c.font = `900 26px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      const st = STATIONS[R.S.variant] || 'KILN STREET';
      const tw = c.measureText(st).width; c.save(); c.translate(x + 125, 221); if (tw > 220) c.scale(220 / tw, 1); c.fillText(st, 0, 0); c.restore();
    } else {
      const ad = pick(rng, ADS); const ac = pick(rng, R.P.neon);
      c.fillStyle = R.lit('#303034'); c.fillRect(x - 6, 176, 202, 152);
      const ag = c.createLinearGradient(x, 182, x + 190, 322);
      ag.addColorStop(0, R.lit(mixA(ac, '#ffffff', 0.2), 1.3)); ag.addColorStop(1, R.lit(mul(ac, 0.5), 1.3));
      c.fillStyle = ag; c.fillRect(x, 182, 190, 140);
      c.fillStyle = R.lit('#ffffff', 1.3); c.font = `900 28px ${SIGN_FONT}`; c.textAlign = 'center';
      c.save(); c.translate(x + 95, 230); const tw = c.measureText(ad[0]).width; if (tw > 170) c.scale(170 / tw, 1); c.fillText(ad[0], 0, 0); c.restore();
      c.font = `700 13px ${SIGN_FONT}`; c.fillStyle = R.lit('#101010', 1.3); c.fillText(ad[1], x + 95, 300);
      c.fillStyle = R.lit('#101010', 1.3); c.beginPath(); c.arc(x + 95, 266, 16, 0, TAU); c.fill();
      if (rng() < 0.6) paintTag(c, R, x + 10, 290, 150, '#202020', rng);
      if (rng() < 0.4) { c.fillStyle = 'rgba(255,255,255,0.5)'; c.beginPath(); c.moveTo(x + 150, 182); c.lineTo(x + 190, 182); c.lineTo(x + 190, 230); c.fill(); }
    }
  }
  for (let i = 0; i < 6; i++) paintGraffiti(c, R, rng() * W, 340 + rng() * 30, 90 + rng() * 80, 34, pick(rng, GRAFFITI_WORDS), [pick(rng, R.P.neon), '#ffffff', '#101010'], rng);
  // track pit
  g = c.createLinearGradient(0, wb, 0, top + 40);
  g.addColorStop(0, R.lit('#141416')); g.addColorStop(1, R.lit('#060606'));
  c.fillStyle = g; c.fillRect(0, wb, W, top + 40 - wb);
  c.fillStyle = 'rgba(120,110,100,0.12)'; c.beginPath();
  for (let i = 0; i < W * 0.8; i++) c.rect(rng() * W, wb + 40 + rng() * (top - wb - 40), 2, 1.2);
  c.fill();
  for (let ry = 0; ry < 2; ry++) { // rails
    const yy = 500 + ry * 26;
    c.fillStyle = R.lit('#3a3634'); c.fillRect(0, yy, W, 5);
    c.fillStyle = R.lit('#a8a8a8', 1.4); c.fillRect(0, yy, W, 1.4);
  }
  for (let x = 0; x < W; x += 22) { c.fillStyle = R.lit('#201a16'); c.fillRect(x, 506, 12, 22); }
  // ceiling light fixtures baked glow on the wall
  R.st.tubes = [];
  for (let x = 80; x < W; x += 280) {
    c.fillStyle = R.lit('#c8c8c4'); c.fillRect(x, 102, 120, 6);
    lightPool(c, x + 60, 140, 200, 120, lamp, 0.3);
    R.st.tubes.push({ x: x + 60, y: 108, s: rng(), col: lamp });
  }
  R.st.trainCars = null;
}

function subwayAfterWall(ctx, view, R, t, L) {
  // passing train: period 15 s, visible ~4 s
  const period = R.S.variant === 'blue' ? 11 : 15;
  const ph = (t + R.S.level * 1.7) % period;
  const W = L.LW;
  if (!R._trainCar) {
    R._trainCar = makeTrainCar(R, 520, 230, { body: R.S.variant === 'red' ? '#8a3a30' : '#9aa0a8', stripe: R.P.neon[0], interior: R.S.variant === 'red' ? '#ff9a60' : '#fff0c8', graffiti: true, seed: 5 });
  }
  const approach = ph > period - 1.6 ? (ph - (period - 1.6)) / 1.6 : 0;
  if (approach > 0) { ctx.globalCompositeOperation = 'lighter'; glow(ctx, 30, 440, 260 * approach, '#fff4d0', approach * 0.6); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
  if (ph < 4.2) {
    const cars = 6, carL = 520, total = cars * carL;
    const x = -total + (ph / 4.2) * (W + total);
    for (let i = 0; i < cars; i++) {
      const cx = x + i * carL;
      if (cx > W || cx + carL < 0) continue;
      ctx.drawImage(R._trainCar, cx, 290, carL, 230);
    }
    // motion streaks
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (let i = 0; i < 6; i++) ctx.fillRect(x, 300 + i * 35 + hash1(i) * 20, total, 1.2);
    // head light
    ctx.globalCompositeOperation = 'lighter'; glow(ctx, x + total, 470, 120, '#fff4d0', 0.7); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    // wind-blown flicker on wall
    R._trainRumble = 1;
  } else R._trainRumble = 0;
}

function subwayNear(c, W, R) {
  const rng = R.rng(72), top = R.T.floorTop;
  // columns
  for (let x = 120 + rng() * 100; x < W; x += 520 + rng() * 140) {
    const g = c.createLinearGradient(x, 0, x + 46, 0);
    const col = R.S.variant === 'green' ? '#2a5a40' : R.S.variant === 'red' ? '#4a2020' : R.S.variant === 'blue' ? '#203a6a' : '#3a4a5a';
    g.addColorStop(0, R.lit(mul(col, 1.5))); g.addColorStop(0.3, R.lit(col)); g.addColorStop(1, R.lit(mul(col, 0.4)));
    c.fillStyle = g; c.fillRect(x, -40, 46, top + 50);
    c.fillStyle = R.lit(mul(col, 0.6)); c.fillRect(x - 8, -40, 62, 10); c.fillRect(x - 8, top - 10, 62, 20);
    c.fillStyle = R.lit('#b0b0a8'); for (let y = 0; y < top; y += 40) { c.fillRect(x + 6, y, 2, 2); c.fillRect(x + 38, y, 2, 2); }
    if (rng() < 0.6) paintTag(c, R, x + 2, 380, 40, pick(rng, ['#ffffff', '#ff4060', '#40ffd0']), rng);
    // bench or bin next to it
    if (rng() < 0.5) {
      c.fillStyle = R.lit('#5a3a24'); c.fillRect(x + 70, top - 34, 130, 8); c.fillRect(x + 70, top - 54, 130, 6);
      c.fillStyle = R.lit('#202022'); c.fillRect(x + 76, top - 26, 5, 30); c.fillRect(x + 190, top - 26, 5, 30);
    } else {
      c.fillStyle = R.lit('#2a3a2a'); c.fillRect(x + 70, top - 50, 34, 56);
      c.fillStyle = R.lit('#3a4a3a'); c.fillRect(x + 66, top - 54, 42, 6);
    }
  }
  // hanging signs from ceiling
  for (let x = 300 + rng() * 200; x < W - 200; x += 700 + rng() * 300) {
    c.fillStyle = R.lit('#202024'); c.fillRect(x + 20, -40, 3, 80); c.fillRect(x + 157, -40, 3, 80);
    c.fillStyle = R.lit('#0a0a0c'); c.fillRect(x, 40, 180, 40);
    c.fillStyle = '#f0f0e0'; c.font = `900 20px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(pick(rng, ['EXIT', 'UPTOWN', 'TRACK 2', 'DOWNTOWN']), x + 100, 61);
    c.fillStyle = R.P.neon[0]; c.beginPath(); c.arc(x + 18, 60, 9, 0, TAU); c.fill();
    c.fillStyle = '#101010'; c.font = `900 12px ${SIGN_FONT}`; c.fillText('9', x + 18, 61);
  }
  // platform edge face visible beyond floorTop
  c.fillStyle = R.lit('#3a3a36'); c.fillRect(0, top - 4, W, 50);
}

function subwayFloor(c, R, G) {
  const rng = R.rng(903);
  const base = R.litA(R.S.variant === 'red' ? '#7a6a60' : R.S.variant === 'green' ? '#6a7a6e' : '#8a867a', 1.1);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  // tile grid
  c.strokeStyle = 'rgba(0,0,0,0.25)'; c.lineWidth = 1;
  c.beginPath();
  for (let d = G.dFar + 30; d < G.dNear + 50; d += 40) { const y = G.Y(d); c.moveTo(0, y); c.lineTo(G.W, y); }
  for (let wx = U0; wx < U1; wx += 40) { c.moveTo(G.X(wx), 0); c.lineTo(G.X(wx), G.H); }
  c.stroke();
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.008), 'rgba(255,255,255,0.08)', 'rgba(0,0,0,0.15)');
  // gum and grime
  for (let i = 0; i < 260; i++) { const x = rng() * G.W, y = rng() * G.H; c.fillStyle = 'rgba(0,0,0,0.25)'; c.beginPath(); c.ellipse(x, y, 2 + rng() * 3, (1 + rng()) * G.S(y) * 0.6, 0, 0, TAU); c.fill(); }
  // platform edge: concrete lip + yellow tactile stripe
  const y0 = G.Y(G.dFar), y1 = G.Y(G.dFar + 18), y2 = G.Y(G.dFar + 46);
  c.fillStyle = R.lit('#b8b2a2'); c.fillRect(0, y0, G.W, y1 - y0);
  c.fillStyle = R.lit('#e8c020', 1.3); c.fillRect(0, y1, G.W, y2 - y1);
  c.fillStyle = 'rgba(0,0,0,0.25)';
  for (let wx = U0; wx < U1; wx += 8) for (let k = 0; k < 3; k++) { const yy = y1 + (y2 - y1) * (k + 0.5) / 3; c.fillRect(G.X(wx), yy - 0.6, 3, 1.2); }
  // light pools from ceiling
  for (const tb of R.st.tubes || []) lightPool(c, G.X(tb.x * 1.05 - 60), G.Y(-20), 260, 70, tb.col, 0.18);
}

function subwayFront(ctx, view, R, t) {
  // fluorescent tubes on the near ceiling (screen space, parallax 0.95)
  const off = R.off(view, 0.95);
  ctx.globalCompositeOperation = 'lighter';
  for (let x = -200; x < 2400; x += 380) {
    const sx = x - off;
    if (sx < -200 || sx > view.w + 200) continue;
    const f = flick(t, x * 0.013 + R.S.level);
    glow(ctx, sx + 70, -6, 180, R.S.variant === 'red' ? '#ffb080' : '#e8f0ff', 0.18 * f);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = 'rgba(20,20,24,0.9)';
  for (let x = -200; x < 2400; x += 380) { const sx = x - off; if (sx < -200 || sx > view.w + 200) continue; ctx.fillRect(sx, -20, 140, 22); }
  ctx.fillStyle = 'rgba(240,248,255,0.9)';
  for (let x = -200; x < 2400; x += 380) { const sx = x - off; if (sx < -200 || sx > view.w + 200) continue; if (flick(t, x * 0.013 + R.S.level) > 0.5) ctx.fillRect(sx + 6, 0, 128, 4); }
}

const THEME_SUBWAY = {
  floorTop: 552, vy: 262, reflect: 0.1, indoor: true,
  layers: (R) => [
    { id: 'wall', f: 0.72, y0: -100, y1: 592, cap: 2.2, paint: subwayWall, after: subwayAfterWall },
    { id: 'near', f: 0.85, y0: -60, y1: 600, cap: 2.5, paint: subwayNear },
  ],
  floor: subwayFloor,
  front: subwayFront,
  props: ['pillar', 'bin', 'bags'],
  lightDir: { x: 0.1, y: -1 },
};

// ---------- DOCKS ----------
function docksWater(c, W, R) {
  const rng = R.rng(81), top = R.T.floorTop, hz = 432;
  const sky = R.P.sky;
  const g = c.createLinearGradient(0, hz, 0, top + 40);
  g.addColorStop(0, mix(sky[sky.length - 1], '#000000', 0.35)); g.addColorStop(0.25, mix(sky[2], '#000000', 0.5)); g.addColorStop(1, mix(sky[0], '#000000', 0.5));
  c.fillStyle = g; c.fillRect(0, hz, W, top + 40 - hz);
  // ripple texture
  c.strokeStyle = 'rgba(255,255,255,0.05)'; c.lineWidth = 1; c.beginPath();
  for (let i = 0; i < W * 0.35; i++) { const y = hz + Math.pow(rng(), 1.5) * (top + 40 - hz); const x = rng() * W; const l = 6 + (y - hz) * 0.25 * rng(); c.moveTo(x, y); c.lineTo(x + l, y); }
  c.stroke();
  // moon / sun reflection column (base glow)
  const cx = R.st.celX * (L_WATER_W(W) / W);
  const col = R.S.timeOfDay === 'night' ? '#e8e4d0' : R.S.timeOfDay === 'dusk' ? '#ff9a4a' : '#ffd0a0';
  R.st.reflX = cx; R.st.reflCol = col;
  const rg = c.createLinearGradient(cx - 80, 0, cx + 80, 0);
  rg.addColorStop(0, css(col, 0)); rg.addColorStop(0.5, css(col, R.S.weather === 'fog' ? 0.12 : 0.22)); rg.addColorStop(1, css(col, 0));
  c.fillStyle = rg; c.fillRect(cx - 80, hz, 160, top - hz);
  // distant ship
  const sx = W * (0.15 + rng() * 0.25);
  c.fillStyle = mix(sky[0], R.P.fog, 0.35);
  c.beginPath(); c.moveTo(sx, hz - 2); c.lineTo(sx + 260, hz - 2); c.lineTo(sx + 240, hz + 10); c.lineTo(sx + 14, hz + 10); c.fill();
  c.fillRect(sx + 30, hz - 22, 60, 20); c.fillRect(sx + 40, hz - 40, 14, 18); c.fillRect(sx + 120, hz - 14, 110, 12);
  R.st.shipLights = [{ x: sx + 47, y: hz - 42, s: 0.3 }, { x: sx + 250, y: hz - 4, s: 0.7 }];
  // horizon haze
  const hg = c.createLinearGradient(0, hz - 6, 0, hz + 30);
  hg.addColorStop(0, css(R.P.fog, 0.6)); hg.addColorStop(1, css(R.P.fog, 0));
  c.fillStyle = hg; c.fillRect(0, hz - 6, W, 36);
}
const L_WATER_W = (W) => W;

function docksFar(c, W, R) {
  R.st.farLights = paintSkyline(c, W, R, { base: 434, hMin: 30, hMax: 210, wMin: 30, wMax: 80, col: R.litA('#1a1e2e'), fogAmt: 0.6, win: true, winW: 2, winH: 2, winGX: 5, winGY: 6, litP: R.amb < 0.6 ? 0.3 : 0.02, baseFog: 0.5, seed: 23, extra: 4 });
  // suspension bridge
  const rng = R.rng(82);
  const bx = W * (0.55 + rng() * 0.2), span = 560, by = 400;
  const col = css(mixA(R.litA('#20242e'), R.P.fog, 0.5));
  c.fillStyle = col; c.strokeStyle = col;
  c.fillRect(bx, by - 120, 8, 150); c.fillRect(bx + span, by - 120, 8, 150);
  c.fillRect(bx - 300, by, span + 600, 5);
  c.lineWidth = 1.4; c.beginPath(); c.moveTo(bx - 300, by); c.quadraticCurveTo(bx - 120, by - 40, bx + 4, by - 120);
  c.quadraticCurveTo(bx + span / 2, by + 30, bx + span + 4, by - 120); c.quadraticCurveTo(bx + span + 120, by - 40, bx + span + 300, by); c.stroke();
  c.lineWidth = 0.6; c.beginPath();
  for (let x = bx - 280; x < bx + span + 300; x += 14) {
    let y;
    if (x < bx) { const u = (x - (bx - 300)) / 300; y = by - 120 * u * u; }
    else if (x > bx + span) { const u = 1 - (x - bx - span) / 300; y = by - 120 * u * u; }
    else { const u = (x - bx) / span; y = by - 120 + 4 * 125 * u * (1 - u) * 1; y = by - 120 * (1 - 4 * u * (1 - u)) - 2; }
    c.moveTo(x, y); c.lineTo(x, by);
  }
  c.stroke();
  R.st.bridgeLights = [];
  for (let x = bx - 290; x < bx + span + 300; x += 30) R.st.bridgeLights.push({ x, y: by + 1, s: x * 0.01 });
  c.fillStyle = R.amb < 0.6 ? 'rgba(255,220,150,0.9)' : 'rgba(0,0,0,0)';
  for (const L of R.st.bridgeLights) c.fillRect(L.x, L.y - 1, 2, 2);
  // skyline light reflections into water band below base (baked streaks)
  if (R.amb < 0.6) {
    c.save(); c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < W / 6; i++) {
      const x = rng() * W, h = 10 + rng() * 60;
      c.fillStyle = css(pick(rng, R.winCols), 0.08 + rng() * 0.1); c.fillRect(x, 436, 1.5 + rng() * 2, h);
    }
    c.restore();
  }
}

function paintContainer(c, R, x, y, w, h, col) {
  const g = c.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, R.lit(mul(col, 1.15))); g.addColorStop(1, R.lit(mul(col, 0.7)));
  c.fillStyle = g; c.fillRect(x, y, w, h);
  c.fillStyle = 'rgba(0,0,0,0.22)';
  for (let xx = x + 4; xx < x + w - 2; xx += 6) c.fillRect(xx, y + 3, 2, h - 6);
  c.fillStyle = 'rgba(0,0,0,0.4)'; c.fillRect(x, y, w, 3); c.fillRect(x, y + h - 3, w, 3); c.fillRect(x, y, 3, h); c.fillRect(x + w - 3, y, 3, h);
  c.fillStyle = 'rgba(255,255,255,0.1)'; c.fillRect(x, y + 3, w, 1.5);
}

function docksMid(c, W, R) {
  const rng = R.rng(83), top = R.T.floorTop;
  const cc = ['#b03a24', '#2a6aa0', '#3a8a4a', '#c09020', '#6a6a72', '#8a2a5a', '#d06a20'];
  // container stacks at both sides
  const stacks = [[-60, 420], [W - 380, W + 60]];
  for (const [a, b] of stacks) {
    for (let x = a; x < b; x += 150) {
      const hgt = 2 + Math.floor(rng() * 3);
      for (let k = 0; k < hgt; k++) paintContainer(c, R, x + (k % 2) * 8, top - 10 - (k + 1) * 64, 146, 62, pick(rng, cc));
    }
  }
  // gantry crane
  R.st.craneLights = [];
  const cx = W * (0.3 + rng() * 0.15), cy = top + 10;
  const col = R.lit('#c0582a', 0.9);
  c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 7;
  c.beginPath();
  c.moveTo(cx, cy); c.lineTo(cx + 40, cy - 330); c.moveTo(cx + 180, cy); c.lineTo(cx + 140, cy - 330);
  c.stroke();
  c.lineWidth = 2.5; c.beginPath();
  for (let y = cy - 30; y > cy - 320; y -= 48) { const u = (cy - y) / 330; c.moveTo(cx + 40 * u, y); c.lineTo(cx + 180 - 40 * u, y - 48); c.moveTo(cx + 180 - 40 * u, y); c.lineTo(cx + 40 * u, y - 48); }
  c.stroke();
  c.fillRect(cx - 160, cy - 352, 560, 22);
  c.lineWidth = 2; c.beginPath();
  for (let x = cx - 160; x < cx + 400; x += 22) { c.moveTo(x, cy - 330); c.lineTo(x + 11, cy - 352); c.lineTo(x + 22, cy - 330); }
  c.stroke();
  c.fillRect(cx + 50, cy - 400, 80, 50);
  c.fillStyle = R.amb < 0.6 ? 'rgba(255,220,140,0.9)' : R.lit('#304050'); c.fillRect(cx + 60, cy - 390, 26, 16);
  // cable & hook
  c.strokeStyle = R.lit('#202020'); c.lineWidth = 1.5; c.beginPath(); c.moveTo(cx + 300, cy - 330); c.lineTo(cx + 300, cy - 180); c.stroke();
  paintContainer(c, R, cx + 230, cy - 180, 146, 62, pick(rng, cc));
  R.st.craneLights.push({ x: cx - 158, y: cy - 354, s: 0.1 }, { x: cx + 398, y: cy - 354, s: 0.6 }, { x: cx + 90, y: cy - 402, s: 0.35 });
  // haze
  c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = css(R.P.fog, R.S.weather === 'fog' ? 0.55 : 0.2); c.fillRect(0, 0, W, top + 40); c.restore();
}

function docksNear(c, W, R) {
  const rng = R.rng(84), top = R.T.floorTop;
  R.st.lamps = [];
  // dock edge wall
  c.fillStyle = R.lit('#3a3a3c'); c.fillRect(0, top - 14, W, 60);
  c.fillStyle = R.lit('#6a6a68'); c.fillRect(0, top - 14, W, 4);
  // pilings
  for (let x = 30; x < W; x += 180 + rng() * 60) {
    c.fillStyle = R.lit('#3a2a1e'); c.fillRect(x, top - 60, 18, 50);
    c.fillStyle = R.lit('#5a4430'); c.fillRect(x, top - 60, 18, 4);
  }
  // chain railing between bollards
  c.strokeStyle = R.lit('#8a8a80'); c.lineWidth = 2;
  for (let x = 0; x < W; x += 120) {
    c.fillStyle = R.lit('#2a2a2e'); c.fillRect(x - 5, top - 70, 10, 58); c.fillRect(x - 8, top - 74, 16, 6);
    c.beginPath(); c.moveTo(x, top - 64); c.quadraticCurveTo(x + 60, top - 40, x + 120, top - 64); c.stroke();
  }
  // lamp posts
  for (let x = 200 + rng() * 200; x < W; x += 560 + rng() * 200) {
    c.fillStyle = R.lit('#1e1e22'); c.fillRect(x, 230, 7, top - 230); c.fillRect(x - 6, top - 20, 19, 10);
    c.beginPath(); c.moveTo(x + 3, 232); c.quadraticCurveTo(x + 10, 210, x + 46, 214); c.lineTo(x + 46, 220); c.quadraticCurveTo(x + 14, 216, x + 8, 236); c.fill();
    c.fillRect(x + 32, 214, 28, 9);
    const col = pick(rng, ['#ffc070', '#ffe0a0', '#d0e8ff']);
    if (R.amb < 0.75) { lightCone(c, x + 46, 222, 20, 260, top - 230, col, 0.12); }
    R.st.lamps.push({ x: x + 46, y: 224, col, s: rng() });
  }
  // crates and barrels clusters at both ends
  for (const ax of [40, W - 300]) {
    for (let k = 0; k < 4; k++) {
      const bx = ax + k * 55 + rng() * 10;
      if (rng() < 0.5) {
        c.fillStyle = R.lit('#7a5a3a'); c.fillRect(bx, top - 52, 50, 46);
        c.strokeStyle = R.lit('#4a3420'); c.lineWidth = 3; c.strokeRect(bx + 2, top - 50, 46, 42); c.beginPath(); c.moveTo(bx + 2, top - 50); c.lineTo(bx + 48, top - 8); c.stroke();
      } else {
        const bc = pick(rng, ['#2a4a8a', '#8a2a2a', '#2a6a3a']);
        const g = c.createLinearGradient(bx, 0, bx + 36, 0); g.addColorStop(0, R.lit(mul(bc, 1.3))); g.addColorStop(1, R.lit(mul(bc, 0.5)));
        c.fillStyle = g; c.fillRect(bx, top - 56, 36, 50);
        c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(bx, top - 44, 36, 3); c.fillRect(bx, top - 22, 36, 3);
      }
    }
  }
  // coiled rope
  c.strokeStyle = R.lit('#a08a5a'); c.lineWidth = 3;
  for (let r = 6; r < 22; r += 4) { c.beginPath(); c.ellipse(W * 0.5, top - 6, r * 1.6, r * 0.5, 0, 0, TAU); c.stroke(); }
}

function docksAfterWater(ctx, view, R, t, L) {
  const hz = 432, top = R.T.floorTop;
  const cx = R.st.reflX, col = R.st.reflCol;
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = css(col, 0.5);
  ctx.beginPath();
  for (let i = 0; i < 70; i++) {
    const u = hash1(i * 3.1), y = hz + 4 + Math.pow(u, 1.4) * (top - hz);
    const spread = 18 + (y - hz) * 0.7;
    const x = cx + (hash1(i * 7.7 + Math.floor(t * 2 + i * 0.3)) - 0.5) * spread * 2;
    const w = 4 + (y - hz) * 0.15 * (0.5 + 0.5 * Math.sin(t * 2.3 + i));
    ctx.rect(x - w / 2, y, w, 1 + (y - hz) * 0.012);
  }
  ctx.globalAlpha = R.S.weather === 'fog' ? 0.35 : 0.8; ctx.fill(); ctx.globalAlpha = 1;
  if (R.amb < 0.6) {
    ctx.fillStyle = 'rgba(255,210,140,0.5)'; ctx.beginPath();
    for (let i = 0; i < 50; i++) {
      const x = hash1(i * 5.3) * L.LW, y = hz + 4 + hash1(i * 2.2) * 30;
      if (Math.sin(t * 3 + i * 2) > 0.2) ctx.rect(x + Math.sin(t * 2 + i) * 3, y, 4 + hash1(i) * 8, 1);
    }
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  drawBlinkers(ctx, R.st.shipLights, t, '#ff4040', 6);
}

function docksFloor(c, R, G) {
  const rng = R.rng(904);
  const base = R.litA(R.P.floor);
  c.fillStyle = css(mul(base, 0.4)); c.fillRect(0, 0, G.W, G.H);
  // planks run along x (across the view); seams at perspective depths
  let row = 0;
  for (let d = G.dFar - 10; d < G.dNear + 40; d += 22, row++) {
    const y0 = G.Y(d), y1 = G.Y(d + 22);
    let wx = U0 - rng() * 300;
    while (wx < U1) {
      const len = 180 + rng() * 320;
      const k = 0.75 + rng() * 0.45;
      const g = c.createLinearGradient(0, y0, 0, y1);
      g.addColorStop(0, css(mul(base, k * 1.1))); g.addColorStop(1, css(mul(base, k * 0.8)));
      c.fillStyle = g; c.fillRect(G.X(wx) + 1, y0 + 0.6, len - 2, Math.max(0.6, y1 - y0 - 1.2));
      c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(G.X(wx + 6), y0 + (y1 - y0) * 0.3, 2, 1.2); c.fillRect(G.X(wx + len - 8), y0 + (y1 - y0) * 0.3, 2, 1.2);
      wx += len;
    }
  }
  // wood grain
  c.strokeStyle = 'rgba(0,0,0,0.12)'; c.lineWidth = 0.6; c.beginPath();
  for (let i = 0; i < 1400; i++) { const x = rng() * G.W, y = rng() * G.H; c.moveTo(x, y); c.lineTo(x + 20 + rng() * 60, y + (rng() - 0.5) * 0.6); }
  c.stroke();
  if (R.S.weather === 'rain') floorPuddles(c, G, R, rng, 14, { alpha: 0.6, neonMix: 0.3 });
  for (const L of R.st.lamps || []) lightPool(c, G.X(L.x + 50), G.Y(G.dFar + 30), 200, 40, L.col, R.amb < 0.75 ? 0.3 : 0);
}

const THEME_DOCKS = {
  floorTop: 552, vy: 250, reflect: 0.06,
  layers: (R) => {
    const rngc = R.rng(80);
    R.st.celX = 300 + rngc() * 800;
    return [
      skyLayer({ celX: R.st.celX, moonR: 46, moonY: 120, sunY: 400, sunR: 60, horizon: 440, clouds: R.S.weather === 'clear' ? 4 : 12 }),
      { id: 'far', f: 0.12, y0: 150, y1: 444, cap: 1.5, paint: docksFar, after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.farLights, t, '#ff3030', 7) },
      { id: 'water', f: 0.05, y0: 426, y1: 600, cap: 1.5, paint: docksWater, after: docksAfterWater },
      { id: 'mid', f: 0.45, y0: 120, y1: 590, cap: 2, paint: docksMid, after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.craneLights, t, '#ff2a2a', 12, 0.8) },
      { id: 'near', f: 0.85, y0: 190, y1: 600, cap: 2.5, paint: docksNear, after: (ctx, v, R, t) => {
        if (R.amb < 0.75) { ctx.globalCompositeOperation = 'lighter'; for (const L of R.st.lamps) glow(ctx, L.x, L.y, 60, L.col, 0.6 * flick(t, L.s * 9)); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
      } },
    ];
  },
  floor: docksFloor,
  props: ['bollard', 'crate', 'pole', 'rope'],
  lightDir: { x: 0.45, y: -0.89 },
};

// ---------- ROOFTOP ----------
const BILLBOARDS = ['KRAKEN COLA', 'NOVA JEANS', 'ZIP CAB', 'HOTEL ORBIT', 'BIG WIN LOTTO', 'SKYLINE FM'];

function rooftopNear(c, W, R) {
  const rng = R.rng(91), top = R.T.floorTop;
  R.st.lamps = []; R.st.vents = []; R.st.mast = [];
  // parapet wall
  const pc = R.litA(R.S.variant === 'billboard' ? '#6a6460' : '#7a4a3a');
  paintBricks(c, 0, top - 66, W, 110, pc, rng, { bh: 8, bw: 20 });
  c.fillStyle = R.lit('#8a8680'); c.fillRect(0, top - 74, W, 10); c.fillStyle = R.lit('#b0aca4'); c.fillRect(0, top - 74, W, 2);
  c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(0, top - 64, W, 5);
  // water tower(s)
  const towers = R.S.variant === 'tank' ? 2 : 1;
  for (let i = 0; i < towers; i++) {
    const tx = (i === 0 ? 0.12 : 0.72) * W + rng() * 120, tw = 130, th = 140, ty = top - 74 - 110 - th;
    c.fillStyle = R.lit('#222226');
    c.fillRect(tx + 10, ty + th, 6, 110); c.fillRect(tx + tw - 16, ty + th, 6, 110); c.fillRect(tx + tw / 2 - 3, ty + th, 6, 110);
    c.strokeStyle = R.lit('#222226'); c.lineWidth = 2; c.beginPath();
    c.moveTo(tx + 13, ty + th); c.lineTo(tx + tw - 13, ty + th + 100); c.moveTo(tx + tw - 13, ty + th); c.lineTo(tx + 13, ty + th + 100); c.stroke();
    const g = c.createLinearGradient(tx, 0, tx + tw, 0);
    g.addColorStop(0, R.lit('#6a4a32', 1.2)); g.addColorStop(0.35, R.lit('#7a5a3c', 1.3)); g.addColorStop(1, R.lit('#2a1c12'));
    c.fillStyle = g; c.fillRect(tx, ty, tw, th);
    c.fillStyle = 'rgba(0,0,0,0.3)'; for (let x = tx; x < tx + tw; x += 9) c.fillRect(x, ty, 1.5, th);
    c.fillStyle = R.lit('#1a1a1c'); for (let y = ty + 14; y < ty + th; y += 34) c.fillRect(tx - 2, y, tw + 4, 4);
    c.fillStyle = R.lit('#3a3434');
    c.beginPath(); c.moveTo(tx - 8, ty + 2); c.lineTo(tx + tw / 2, ty - 50); c.lineTo(tx + tw + 8, ty + 2); c.closePath(); c.fill();
    c.fillRect(tx + tw / 2 - 2, ty - 62, 4, 14);
    // ladder
    c.fillStyle = R.lit('#1a1a1a'); c.fillRect(tx + tw - 30, ty + 10, 2, th + 90); c.fillRect(tx + tw - 18, ty + 10, 2, th + 90);
    for (let y = ty + 16; y < ty + th + 100; y += 9) c.fillRect(tx + tw - 30, y, 14, 1.5);
    if (rng() < 0.7) paintGraffiti(c, R, tx + 10, ty + th * 0.4, tw - 30, 30, pick(rng, GRAFFITI_WORDS), [pick(rng, R.P.neon), '#ffffff', '#101010'], rng);
  }
  // stair bulkhead
  const bx = W * 0.45 + rng() * 200;
  c.fillStyle = R.lit('#5a5652'); c.fillRect(bx, top - 230, 170, 160);
  c.fillStyle = R.lit('#3a3632'); c.fillRect(bx - 6, top - 238, 182, 12);
  c.fillStyle = R.lit('#2a3a4a'); c.fillRect(bx + 30, top - 190, 56, 118);
  c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(bx + 36, top - 184, 44, 40);
  const lc = '#ffd090';
  paintLampFixture(c, R, bx + 50, top - 196, lc, R.amb < 0.75);
  R.st.lamps.push({ x: bx + 69, y: top - 202, col: lc, s: rng() });
  // AC units with fans
  for (let k = 0; k < 3; k++) {
    const ax = rng() * (W - 140);
    if (Math.abs(ax - bx) < 200) continue;
    c.fillStyle = R.lit('#8a8c90'); c.fillRect(ax, top - 120, 110, 50);
    c.fillStyle = R.lit('#4a4c50'); for (let q = 0; q < 10; q++) c.fillRect(ax + 6 + q * 10, top - 112, 5, 36);
    R.st.vents.push({ x: ax + 55, y: top - 124, s: rng(), h: 140, r: 10, grow: 50, a: 0.16, rate: 0.3 });
  }
  // billboard on scaffold
  if (R.S.variant === 'billboard' || rng() < 0.5) {
    const sx = W * 0.62 + rng() * 150, sy = -10;
    c.strokeStyle = R.lit('#202024'); c.lineWidth = 4; c.beginPath();
    for (let x = sx + 20; x < sx + 420; x += 100) { c.moveTo(x, sy + 150); c.lineTo(x, top - 74); }
    for (let x = sx + 20; x < sx + 320; x += 100) { c.moveTo(x, sy + 160); c.lineTo(x + 100, top - 80); }
    c.stroke();
    const col = pick(rng, R.P.neon);
    const g = c.createLinearGradient(sx, sy, sx + 440, sy + 150);
    g.addColorStop(0, R.lit(mixA(col, '#ffffff', 0.3), 1.4)); g.addColorStop(1, R.lit(mixA(col, '#101020', 0.5), 1.4));
    c.fillStyle = g; c.fillRect(sx, sy, 440, 150);
    c.fillStyle = R.lit('#1a1a1e'); c.fillRect(sx - 6, sy - 6, 452, 8); c.fillRect(sx - 6, sy + 148, 452, 8);
    const txt = pick(rng, BILLBOARDS);
    neonText(c, txt, sx + 220, sy + 70, 52, R.neonOn ? '#ffffff' : '#0c0c18', { on: R.neonOn });
    c.fillStyle = R.lit('#101010', 1.4); c.font = `700 16px ${SIGN_FONT}`; c.textAlign = 'center'; c.fillText('THE CITY NEVER SLEEPS', sx + 220, sy + 120);
    if (R.neonOn) { for (let x = sx + 30; x < sx + 420; x += 90) { c.fillStyle = R.lit('#202020'); c.fillRect(x, sy + 150, 4, 14); lightCone(c, x + 2, sy + 150, 6, 90, -150, '#fff0d0', 0.0); } R.st.billboard = { x: sx + 220, y: sy + 75, col }; }
  }
  // antenna mast
  const mx = W * 0.3 + rng() * 120;
  c.fillStyle = R.lit('#18181c'); c.fillRect(mx, -60, 4, top - 10);
  c.strokeStyle = R.lit('#18181c'); c.lineWidth = 1; c.beginPath(); c.moveTo(mx + 2, -40); c.lineTo(mx - 80, top - 74); c.moveTo(mx + 2, -40); c.lineTo(mx + 80, top - 74); c.stroke();
  for (let y = 0; y < 200; y += 50) { c.fillRect(mx - 14, y, 32, 2); }
  R.st.mast.push({ x: mx + 2, y: -62, s: 0 }, { x: mx + 2, y: 100, s: 0.5 });
  // pipes along parapet
  c.fillStyle = R.lit('#5a5a60'); c.fillRect(0, top - 40, W, 7); c.fillStyle = R.lit('#9a9aa0'); c.fillRect(0, top - 40, W, 1.5);
}

function rooftopFloor(c, R, G) {
  const rng = R.rng(905);
  const base = R.litA(R.P.floor);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  // tar paper sheets: seams along x at depths + vertical overlaps
  c.strokeStyle = 'rgba(0,0,0,0.35)'; c.lineWidth = 1.5; c.beginPath();
  for (let d = G.dFar; d < G.dNear + 60; d += 90) { const y = G.Y(d); c.moveTo(0, y); c.lineTo(G.W, y); }
  c.stroke();
  for (let i = 0; i < 26; i++) { // patches
    const x = rng() * G.W, y = rng() * G.H, s = G.S(y);
    c.fillStyle = css(mul(base, 0.7 + rng() * 0.5)); c.fillRect(x, y, 60 + rng() * 140, (16 + rng() * 30) * s * 0.5);
  }
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.02), 'rgba(255,255,255,0.09)', 'rgba(0,0,0,0.25)', 1.5, 1);
  floorCracks(c, G, rng, 30, 'rgba(0,0,0,0.4)');
  // vents/skylights in the floor
  for (let i = 0; i < 4; i++) {
    const wx = rng() * 2000, d = G.dFar + 20 + rng() * 60, y = G.Y(d);
    c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(G.X(wx) - 30, y, 70, 10 * G.S(y));
  }
  const wet = R.S.weather === 'rain' || R.S.weather === 'snow';
  floorPuddles(c, G, R, rng, wet ? 22 : 4);
  for (const L of R.st.lamps || []) lightPool(c, G.X(L.x + 50), G.Y(G.dFar + 30), 180, 40, L.col, R.amb < 0.75 ? 0.3 : 0);
}

const THEME_ROOFTOP = {
  floorTop: 545, vy: 235, reflect: 0.04,
  layers: (R) => [
    skyLayer({ clouds: R.S.weather === 'clear' ? 6 : 14, after: (ctx, view, R, t, L) => {
      const T = (t + R.S.level * 3) % 26;
      if (T < 14) { const x = -80 + (T / 14) * (L.LW + 160); drawHelicopter(ctx, x, 120 + Math.sin(t * 0.5) * 10, t, 1, R, R.amb < 0.6); }
    }}),
    { id: 'far', f: 0.12, y0: 40, y1: 560, cap: 1.5, paint: (c, W, R) => { R.st.farLights = paintSkyline(c, W, R, { base: 520, hMin: 60, hMax: 300, wMin: 25, wMax: 70, col: R.litA('#20263a'), fogAmt: 0.55, win: true, winW: 1.5, winH: 2, winGX: 4, winGY: 6, litP: R.amb < 0.6 ? 0.35 : 0.02, baseFog: 0.6, baseGlow: R.amb < 0.6 ? '#ff9a50' : null, seed: 24, faceLit: R.amb > 0.8, dayWin: R.amb > 0.8 ? 'rgba(140,180,220,0.25)' : null }); },
      after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.farLights, t, '#ff3030', 6) },
    { id: 'mid', f: 0.3, y0: -40, y1: 560, cap: 2, paint: (c, W, R) => {
      R.st.midLights = paintSkyline(c, W, R, { base: 530, hMin: 180, hMax: 520, wMin: 70, wMax: 170, col: R.litA('#1a1e2c'), fogAmt: 0.3, win: true, winW: 4, winH: 6, winGX: 10, winGY: 14, litP: R.amb < 0.6 ? 0.32 : 0.03, baseFog: 0.5, neon: R.neonOn ? 0.35 : 0, seed: 25, tanks: true, gap: 60, vary: R.amb > 0.5 ? ['#8a7a6a', '#6a7a8a', '#9a8a70', '#5a6a7a', '#7a6a6a'] : null, faceLit: R.amb > 0.8, dayWin: R.amb > 0.8 ? 'rgba(160,200,240,0.3)' : null });
      const rng = R.rng(92); R.st.beams = [];
      if (R.amb < 0.6) for (let i = 0; i < 3; i++) R.st.beams.push({ x: 200 + rng() * (W - 400), y: 520, a0: (rng() - 0.5) * 0.5, amp: 0.5 + rng() * 0.3, sp: 0.25 + rng() * 0.2, ph: rng() * 6, len: 700, w: 46 });
    }, after: (ctx, v, R, t) => { drawSearchlights(ctx, R.st.beams, t, '#dfe8ff', R.excite); drawBlinkers(ctx, R.st.midLights, t, '#ff3030', 9); } },
    { id: 'near', f: 0.85, y0: -80, y1: 590, cap: 2.5, paint: rooftopNear, after: (ctx, v, R, t) => {
      drawSteam(ctx, R.st.vents, t, R.excite);
      drawBlinkers(ctx, R.st.mast, t, '#ff2020', 14, 0.7);
      ctx.globalCompositeOperation = 'lighter';
      if (R.amb < 0.75) for (const L of R.st.lamps) glow(ctx, L.x, L.y + 6, 50, L.col, 0.55 * flick(t, L.s * 11));
      if (R.st.billboard) glow(ctx, R.st.billboard.x, R.st.billboard.y, 320, R.st.billboard.col, 0.12 * flick(t * 0.5, 4));
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    } },
  ],
  floor: rooftopFloor,
  props: ['pipe', 'antenna', 'bin', 'vent'],
  lightDir: { x: 0.5, y: -0.86 },
};

// ---------- GARAGE / FIGHT CLUB ----------
function garageBack(c, W, R) {
  const rng = R.rng(101), top = R.T.floorTop, v = R.S.variant;
  const wallc = v === 'parking' ? '#6a6a66' : '#3a3634';
  const g = c.createLinearGradient(0, -100, 0, top + 40);
  g.addColorStop(0, R.lit(mul(wallc, 0.4))); g.addColorStop(0.5, R.lit(wallc)); g.addColorStop(1, R.lit(mul(wallc, 0.6)));
  c.fillStyle = g; c.fillRect(0, -100, W, top + 140);
  // concrete panel seams + stains
  c.fillStyle = 'rgba(0,0,0,0.25)';
  for (let x = 0; x < W; x += 160) c.fillRect(x, -100, 2, top + 140);
  for (let y = 40; y < top; y += 120) c.fillRect(0, y, W, 2);
  for (let i = 0; i < W / 20; i++) { const x = rng() * W; const sg = c.createLinearGradient(0, 0, 0, 300); sg.addColorStop(0, 'rgba(0,0,0,0.25)'); sg.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = sg; c.fillRect(x, rng() * 200, 4 + rng() * 20, 300); }
  // ceiling beams & pipes
  c.fillStyle = R.lit('#141416'); c.fillRect(0, -100, W, 150);
  for (let x = 0; x < W; x += 260) { c.fillStyle = R.lit('#202024'); c.fillRect(x, -100, 60, 170); }
  c.fillStyle = R.lit('#5a4a3a'); c.fillRect(0, 60, W, 9); c.fillStyle = R.lit('#3a5a6a'); c.fillRect(0, 78, W, 6);
  c.fillStyle = 'rgba(255,255,255,0.12)'; c.fillRect(0, 60, W, 2); c.fillRect(0, 78, W, 1.5);
  // big painted text
  if (v === 'parking') {
    for (let x = 100; x < W; x += 600) {
      c.fillStyle = R.lit('#e8c020', 1.2); c.fillRect(x, 150, 160, 120);
      c.fillStyle = R.lit('#202020', 1.2); c.font = `900 96px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('B3', x + 80, 214);
      c.fillStyle = R.lit('#e8c020', 1.2);
      for (let k = 0; k < 8; k++) { c.save(); c.translate(x + 200 + k * 30, 380); c.transform(1, 0, -0.6, 1, 0, 0); c.fillRect(0, 0, 14, 40); c.restore(); }
    }
  } else {
    paintGraffiti(c, R, W * 0.25, 170, W * 0.5, 110, v === 'cage' ? 'NO RULES' : v === 'ring' ? 'BLOODHOUND' : 'FIGHT NIGHT', [R.P.neon[0], '#ffffff', '#ffe040'], rng);
    for (let i = 0; i < 5; i++) paintGraffiti(c, R, rng() * W, 300 + rng() * 100, 120 + rng() * 120, 40, pick(rng, GRAFFITI_WORDS), [pick(rng, R.P.neon), '#ffffff', '#101010'], rng);
  }
  // caged wall lamps baked glow
  R.st.lamps = [];
  for (let x = 140; x < W; x += 420) {
    c.fillStyle = R.lit('#1a1a1c'); c.fillRect(x - 10, 120, 20, 26);
    const col = v === 'parking' ? '#e0f0ff' : pick(rng, ['#ffb060', '#ff8040', '#ffd090']);
    lightPool(c, x, 140, 160, 130, col, 0.25);
    c.fillStyle = '#fff4d8'; c.fillRect(x - 5, 128, 10, 12);
    R.st.lamps.push({ x, y: 134, col, s: rng() });
  }
  if (v === 'parking') {
    // parked cars silhouettes along the wall
    for (let x = 60 + rng() * 100; x < W - 200; x += 330 + rng() * 120) {
      const cc = pick(rng, ['#7a1a1a', '#1a3a6a', '#2a2a2a', '#c0c0b8', '#3a5a3a']);
      const cy = top - 4;
      const bg = c.createLinearGradient(0, cy - 90, 0, cy);
      bg.addColorStop(0, R.lit(mul(cc, 1.3))); bg.addColorStop(1, R.lit(mul(cc, 0.5)));
      c.fillStyle = bg; c.beginPath();
      c.moveTo(x, cy - 20); c.lineTo(x + 6, cy - 48); c.lineTo(x + 60, cy - 54); c.lineTo(x + 90, cy - 88); c.lineTo(x + 190, cy - 88); c.lineTo(x + 225, cy - 54); c.lineTo(x + 276, cy - 48); c.lineTo(x + 282, cy - 20); c.closePath(); c.fill();
      c.fillStyle = 'rgba(160,190,220,0.25)'; c.beginPath(); c.moveTo(x + 70, cy - 56); c.lineTo(x + 95, cy - 82); c.lineTo(x + 185, cy - 82); c.lineTo(x + 212, cy - 56); c.fill();
      c.fillStyle = R.lit('#0c0c0e'); c.beginPath(); c.arc(x + 58, cy - 16, 20, 0, TAU); c.arc(x + 226, cy - 16, 20, 0, TAU); c.fill();
      c.fillStyle = R.lit('#5a5a60'); c.beginPath(); c.arc(x + 58, cy - 16, 8, 0, TAU); c.arc(x + 226, cy - 16, 8, 0, TAU); c.fill();
      c.fillStyle = '#ff3030'; c.fillRect(x + 2, cy - 44, 6, 8); c.fillStyle = 'rgba(255,255,255,0.12)'; c.fillRect(x + 10, cy - 52, 260, 2);
    }
  } else if (v === 'pit') {
    // barrels and tyres barrier
    for (let x = 0; x < W; x += 54) {
      const bc = pick(rng, ['#3a4a6a', '#6a2a2a', '#4a4a2a', '#2a2a2a']);
      const bg = c.createLinearGradient(x, 0, x + 46, 0); bg.addColorStop(0, R.lit(mul(bc, 1.4))); bg.addColorStop(1, R.lit(mul(bc, 0.4)));
      c.fillStyle = bg; c.fillRect(x, top - 78, 46, 82);
      c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(x, top - 60, 46, 4); c.fillRect(x, top - 26, 46, 4);
      if (rng() < 0.3) { R.st.barrelFires = R.st.barrelFires || []; R.st.barrelFires.push({ x: x + 23, y: top - 78, s: rng() }); }
    }
  }
}

function garageFence(c, W, R) {
  const top = R.T.floorTop, v = R.S.variant;
  if (v === 'cage' || v === 'ring') chainLink(c, R, -20, W + 20, 170, top + 10, { post: 260, barbed: v === 'cage', sp: 14, col: R.lit('#b0b4bc', 1.3) });
  else if (v === 'parking') {
    const rng = R.rng(105);
    for (let x = 80 + rng() * 80; x < W; x += 560) {
      const g = c.createLinearGradient(x, 0, x + 70, 0);
      g.addColorStop(0, R.lit('#8a8a86')); g.addColorStop(0.3, R.lit('#a8a8a2')); g.addColorStop(1, R.lit('#3a3a38'));
      c.fillStyle = g; c.fillRect(x, -60, 70, top + 70);
      c.fillStyle = R.lit('#e8c020', 1.2); for (let y = top - 80; y < top; y += 20) { c.save(); c.beginPath(); c.rect(x, y, 70, 10); c.clip(); c.fillRect(x, y, 70, 10); c.restore(); }
      c.fillStyle = R.lit('#202020', 1.2); for (let y = top - 80; y < top; y += 20) c.fillRect(x, y + 10, 70, 10);
      c.fillStyle = R.lit('#202020', 1.2); c.font = `900 30px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('B3', x + 35, 230);
    }
  } else {
    // ropes for pit
    c.strokeStyle = R.lit('#b03030', 1.3); c.lineWidth = 4;
    for (let k = 0; k < 2; k++) { c.beginPath(); c.moveTo(0, top - 90 + k * 36); for (let x = 0; x <= W; x += 300) c.quadraticCurveTo(x + 150, top - 80 + k * 36, x + 300, top - 90 + k * 36); c.stroke(); }
  }
}

function garageCrowd(R, W, base0) {
  const rng = R.rng(106), v = R.S.variant;
  const neon = R.P.neon;
  const rows = [];
  const n = v === 'parking' ? 1 : 3;
  for (let r = 0; r < n; r++) {
    const sc = 1.0 + r * 0.25;
    rows.push(makeCrowd(rng, {
      x0: -40, x1: W + 40, base: base0 - (n - 1 - r) * 34 + (v === 'parking' ? 0 : 0), scale: sc, spacing: (v === 'parking' ? 150 : 34) * sc,
      gaps: v === 'parking' ? [[W * 0.25, W * 0.75]] : null,
      col: R.lit(mixA('#08080a', R.P.fog, 0.25 * (n - 1 - r))), top: crowdTop(R, r, 0.72 + r * 0.06), rim: css(R.rim, 0.6), rimSide: r % 2 ? 1 : -1,
    }));
  }
  return rows;
}

function garageFloor(c, R, G) {
  const rng = R.rng(906), v = R.S.variant;
  const base = R.litA(v === 'ring' ? '#8a7a68' : R.P.floor, 1.15);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.01), 'rgba(255,255,255,0.07)', 'rgba(0,0,0,0.16)');
  if (v === 'ring') {
    // canvas mat: fabric texture, ring logo circle
    c.strokeStyle = 'rgba(0,0,0,0.06)'; c.lineWidth = 1; c.beginPath();
    for (let wx = U0; wx < U1; wx += 6) { c.moveTo(G.X(wx), 0); c.lineTo(G.X(wx), G.H); } c.stroke();
  } else {
    c.strokeStyle = 'rgba(0,0,0,0.3)'; c.lineWidth = 1.5; c.beginPath();
    for (let wx = U0; wx < U1; wx += 300) { c.moveTo(G.X(wx), 0); c.lineTo(G.X(wx), G.H); }
    for (let d = G.dFar + 40; d < G.dNear; d += 160) { const y = G.Y(d); c.moveTo(0, y); c.lineTo(G.W, y); }
    c.stroke();
  }
  floorCracks(c, G, rng, 40, 'rgba(0,0,0,0.35)');
  // oil / blood stains
  for (let i = 0; i < 26; i++) {
    const x = G.X(rng() * 2200 - 100), y = rng() * G.H, r = 8 + rng() * 40;
    c.save(); c.translate(x, y); c.scale(1, 0.25 * G.S(y)); c.fillStyle = rng() < 0.3 ? 'rgba(90,0,0,0.35)' : 'rgba(0,0,0,0.3)'; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fill(); c.restore();
  }
  if (v === 'parking') {
    // stall lines converging + arrows
    c.fillStyle = R.lit('#e8e0c0', 1.2);
    for (let wx = -1000; wx < 3000; wx += 260) c.fillRect(G.X(wx), 0, 7, G.Y(G.dFar + 140));
    c.fillRect(0, G.Y(G.dFar + 140), G.W, 4 * G.S(G.Y(G.dFar + 140)));
    c.fillStyle = R.lit('#e8c020', 1.2);
    for (let wx = 0; wx < 2200; wx += 600) {
      const y = G.Y(100), s = G.S(y);
      c.beginPath(); c.moveTo(G.X(wx), y); c.lineTo(G.X(wx + 120), y); c.lineTo(G.X(wx + 120), y - 8 * s); c.lineTo(G.X(wx + 170), y + 6 * s); c.lineTo(G.X(wx + 120), y + 20 * s); c.lineTo(G.X(wx + 120), y + 12 * s); c.lineTo(G.X(wx), y + 12 * s); c.fill();
    }
  } else {
    // painted fight circle
    c.strokeStyle = v === 'ring' ? R.lit('#a01818', 1.3) : R.lit('#e8e0d0', 1.2); c.lineWidth = 5;
    c.beginPath();
    for (let a = 0; a <= TAU + 0.01; a += 0.04) {
      const wx = 1000 + Math.cos(a) * 520, d = 20 + Math.sin(a) * 170;
      const x = G.X(wx), y = G.Y(d);
      if (a === 0) c.moveTo(x, y); else c.lineTo(x, y);
    }
    c.stroke();
    if (v === 'ring') {
      c.fillStyle = R.lit('#a01818', 1.3); c.font = `900 60px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.save(); c.translate(G.X(1000), G.Y(20)); c.scale(1, 0.28 * G.S(G.Y(20))); c.fillText('BLOODHOUND', 0, 0); c.restore();
    }
  }
  // overhead light pools
  for (const L of R.st.lamps || []) lightPool(c, G.X(L.x * 1.05), G.Y(G.dFar + 40), 220, 50, L.col, 0.25);
  lightPool(c, G.X(1000), G.Y(30), 900, 160, '#ffffff', 0.12);
}

function garageFront(ctx, view, R, t) {
  // hanging lamps with light shafts (parallax 0.95)
  const off = R.off(view, 0.95);
  const v = R.S.variant;
  const col = v === 'parking' ? '#e8f4ff' : '#ffe2b0';
  ctx.globalCompositeOperation = 'lighter';
  if (!R._shaft) {
    const cv = makeCanvas(128, 256); const c = cv.getContext('2d');
    const g = c.createLinearGradient(0, 0, 0, 256); g.addColorStop(0, 'rgba(255,255,255,0.35)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.beginPath(); c.moveTo(54, 0); c.lineTo(74, 0); c.lineTo(128, 256); c.lineTo(0, 256); c.closePath(); c.fill();
    R._shaft = cv;
  }
  for (let x = 400; x < 2200; x += 600) {
    const sx = x - off;
    if (sx < -300 || sx > view.w + 300) continue;
    const f = v === 'parking' ? flick(t, x * 0.01) : 0.85 + 0.15 * Math.sin(t * 2 + x);
    const sw = Math.sin(t * 0.8 + x) * 0.04;
    ctx.save(); ctx.translate(sx, -10); ctx.rotate(sw);
    ctx.globalAlpha = 0.5 * f * (v === 'ring' || R.S.weather === 'fog' ? 1.3 : 0.8);
    ctx.drawImage(R._shaft, -260, 40, 520, 620);
    ctx.restore();
    glow(ctx, sx + Math.sin(sw) * -40, 34, 70, col, 0.8 * f);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#0a0a0c';
  for (let x = 400; x < 2200; x += 600) {
    const sx = x - off; if (sx < -300 || sx > view.w + 300) continue;
    const sw = Math.sin(t * 0.8 + x) * 0.04;
    ctx.save(); ctx.translate(sx, -10); ctx.rotate(sw);
    ctx.fillRect(-1, -10, 2, 34); ctx.beginPath(); ctx.moveTo(-26, 44); ctx.lineTo(26, 44); ctx.lineTo(10, 24); ctx.lineTo(-10, 24); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
}

const THEME_GARAGE = {
  floorTop: 548, vy: 250, reflect: 0.08, indoor: true,
  layers: (R) => [
    { id: 'back', f: 0.35, y0: -100, y1: 590, cap: 2, paint: garageBack, after: (ctx, v, R, t) => {
      ctx.globalCompositeOperation = 'lighter';
      for (const L of R.st.lamps) glow(ctx, L.x, L.y, 60, L.col, 0.5 * flick(t, L.s * 7));
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      if (R.st.barrelFires) for (const f of R.st.barrelFires) drawFlame(ctx, f.x, f.y, 22, t, f.s * 10);
    } },
    { id: 'crowd', f: 0.6, y0: 0, y1: 0, paint: null, init: (R, W) => { R.st.crowd = garageCrowd(R, W, R.T.floorTop + 4); }, after: (ctx, v, R, t) => { for (const cr of R.st.crowd) drawCrowd(ctx, cr, t, R.excite); } },
    { id: 'near', f: 0.82, y0: 120, y1: 600, cap: 2.5, paint: garageFence },
  ],
  floor: garageFloor,
  front: garageFront,
  props: ['pillar', 'tire', 'bin', 'rope'],
  lightDir: { x: 0, y: -1 },
};

// ---------- COURT ----------
const COURT_COL = { green: '#2a6a4a', red: '#8a3a2a', blue: '#2a4a8a', purple: '#5a2a7a' };

function courtEl(c, W, R) {
  const rng = R.rng(111), top = R.T.floorTop;
  const col = R.lit(mixA('#2a3a3a', R.P.fog, 0.15));
  const deckY = 170;
  // columns
  for (let x = 60; x < W; x += 360) {
    c.fillStyle = col; c.fillRect(x, deckY + 40, 18, top - deckY - 20);
    c.fillRect(x - 10, top - 20, 38, 12);
    c.strokeStyle = col; c.lineWidth = 3; c.beginPath(); c.moveTo(x - 40, deckY + 40); c.lineTo(x + 9, deckY + 110); c.lineTo(x + 58, deckY + 40); c.stroke();
  }
  // deck girder lattice
  c.fillStyle = col; c.fillRect(0, deckY, W, 8); c.fillRect(0, deckY + 36, W, 8);
  c.lineWidth = 2.5; c.strokeStyle = col; c.beginPath();
  for (let x = 0; x < W; x += 24) { c.moveTo(x, deckY + 8); c.lineTo(x + 12, deckY + 36); c.lineTo(x + 24, deckY + 8); }
  c.stroke();
  c.fillStyle = 'rgba(255,255,255,0.08)'; c.fillRect(0, deckY, W, 1.5);
  // rails on top
  c.fillStyle = col; c.fillRect(0, deckY - 6, W, 4);
  for (let x = 0; x < W; x += 16) c.fillRect(x, deckY - 8, 8, 3);
  R.st.deckY = deckY;
}

function courtWall(c, W, R) {
  const rng = R.rng(112), top = R.T.floorTop;
  // tenement backs (mid distance) are in another layer; this is the mural wall
  const wy = 330;
  const base = R.litA(pick(rng, ['#8a8478', '#7a5a4a', '#6a6a72']));
  paintBricks(c, 0, wy, W, top + 40 - wy, base, rng, { bh: 10, bw: 24 });
  c.fillStyle = R.lit('#5a5650'); c.fillRect(0, wy - 8, W, 10);
  // murals
  let x = 30;
  while (x < W - 100) {
    const w = 260 + rng() * 260;
    // mural background blob
    const mc = pick(rng, R.P.neon), mc2 = pick(rng, ['#ffd040', '#40c0ff', '#ff4080', '#60ff80', '#ffffff']);
    const g = c.createLinearGradient(x, wy, x + w, top);
    g.addColorStop(0, R.lit(mixA(mc, '#ffffff', 0.15), 1.25)); g.addColorStop(1, R.lit(mixA(mc2, '#000000', 0.2), 1.25));
    c.fillStyle = g; c.beginPath();
    c.moveTo(x, wy + 30); c.bezierCurveTo(x + w * 0.3, wy + 10, x + w * 0.6, wy + 40, x + w, wy + 20);
    c.lineTo(x + w - 10, top - 10); c.bezierCurveTo(x + w * 0.6, top, x + w * 0.3, top - 20, x + 6, top - 6); c.closePath(); c.fill();
    paintGraffiti(c, R, x + 20, wy + 50, w - 40, 90 + rng() * 30, pick(rng, ['BLOCK', 'HOOPS', 'KINGS', 'ROYAL', 'EASTSIDE', 'BALLIN', 'NEXT UP', 'WILD']), [pick(rng, ['#ffffff', '#ffe040', '#202020']), mc, '#101010'], rng);
    x += w + 30 + rng() * 80;
  }
  // shading
  const sg = c.createLinearGradient(0, wy, 0, top);
  sg.addColorStop(0, 'rgba(0,0,0,0.25)'); sg.addColorStop(1, 'rgba(0,0,0,0.05)');
  c.fillStyle = sg; c.fillRect(0, wy, W, top - wy + 40);
}

function courtNear(c, W, R) {
  const rng = R.rng(113), top = R.T.floorTop;
  chainLink(c, R, -20, W + 20, 250, top + 14, { post: 280, sp: 13, col: R.lit('#a8acb4', 1.3) });
  // floodlight poles
  R.st.lamps = [];
  for (let x = 140 + rng() * 60; x < W; x += 620) {
    c.fillStyle = R.lit('#2a2c30'); c.fillRect(x, -40, 10, top + 20);
    c.fillRect(x - 40, -40, 90, 10);
    for (let k = 0; k < 3; k++) { c.fillStyle = R.lit('#1a1a1c'); c.fillRect(x - 36 + k * 30, -30, 24, 16); }
    R.st.lamps.push({ x: x + 5, y: -22, col: '#f0f4ff', s: rng() });
  }
  // hoops at both ends of the world
  for (const hx of [80, W - 180]) {
    const dir = hx < W / 2 ? 1 : -1;
    c.fillStyle = R.lit('#3a3c44'); c.fillRect(hx + 40, 300, 10, top - 290);
    c.beginPath(); c.moveTo(hx + 45, 310); c.lineTo(hx + 45 + dir * 50, 290); c.lineTo(hx + 45 + dir * 50, 296); c.lineTo(hx + 45, 318); c.fill();
    const bx = hx + 45 + dir * 50 - 50;
    c.fillStyle = R.lit('#e8e8e8', 1.2); c.fillRect(bx, 230, 100, 66);
    c.strokeStyle = R.lit('#c03020', 1.2); c.lineWidth = 3; c.strokeRect(bx + 4, 234, 92, 58); c.strokeRect(bx + 34, 258, 32, 26);
    c.strokeStyle = R.lit('#e05020', 1.2); c.lineWidth = 3; c.beginPath(); c.ellipse(bx + 50, 300, 22, 5, 0, 0, TAU); c.stroke();
    c.strokeStyle = R.lit('#e0e0e0', 1.1); c.lineWidth = 1; c.beginPath();
    for (let k = -2; k <= 2; k++) { c.moveTo(bx + 50 + k * 10, 301); c.lineTo(bx + 50 + k * 6, 330); } c.moveTo(bx + 32, 316); c.lineTo(bx + 68, 316); c.stroke();
  }
  // bleachers at sides
  for (const bx of [W * 0.2, W * 0.66]) {
    for (let k = 0; k < 3; k++) { c.fillStyle = R.lit('#8a8a90', 1.1); c.fillRect(bx, top - 20 - k * 24, 260, 5); c.fillStyle = R.lit('#3a3a40'); c.fillRect(bx + 10 + k * 60, top - 20 - k * 24, 4, 22 + k * 24); }
  }
  // boombox & ball
  c.fillStyle = R.lit('#1a1a1e'); c.fillRect(W * 0.45, top - 30, 70, 34); c.fillStyle = R.lit('#5a5a60'); c.beginPath(); c.arc(W * 0.45 + 18, top - 12, 10, 0, TAU); c.arc(W * 0.45 + 52, top - 12, 10, 0, TAU); c.fill();
  c.fillStyle = R.lit('#d06020', 1.2); c.beginPath(); c.arc(W * 0.52, top - 8, 12, 0, TAU); c.fill();
  c.strokeStyle = R.lit('#301008'); c.lineWidth = 1; c.beginPath(); c.moveTo(W * 0.52 - 12, top - 8); c.lineTo(W * 0.52 + 12, top - 8); c.moveTo(W * 0.52, top - 20); c.lineTo(W * 0.52, top + 4); c.stroke();
}

function courtTrain(ctx, view, R, t, L) {
  const period = 19;
  const ph = (t + R.S.level * 2.3) % period;
  if (ph > 5) return;
  if (!R._elCar) R._elCar = makeTrainCar(R, 300, 80, { body: '#8a9298', stripe: R.P.neon[0], interior: '#fff0c0', graffiti: R.S.variant !== 'blue', seed: 9 });
  const cars = 5, carL = 300, total = cars * carL, W = L.LW;
  const dir = Math.floor((t + R.S.level * 2.3) / period) % 2 ? -1 : 1;
  const u = ph / 5;
  const x = dir > 0 ? -total + u * (W + total) : W - u * (W + total);
  for (let i = 0; i < cars; i++) ctx.drawImage(R._elCar, x + i * carL, R.st.deckY - 86, carL, 80);
  // wheel sparks
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 3; i++) { const sx = x + hash1(Math.floor(t * 12) + i) * total; glow(ctx, sx, R.st.deckY - 6, 22, '#ffd080', 0.8); }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

function courtFloor(c, R, G) {
  const rng = R.rng(907);
  const cc = R.litA(COURT_COL[R.S.variant] || COURT_COL.green, 1.1);
  const out = R.litA('#3a3a3e', 1.1);
  c.fillStyle = css(out); c.fillRect(0, 0, G.W, G.H);
  // court surface from world -200..2200, depth -150..+200
  const y0 = G.Y(-150), y1 = G.Y(240);
  c.fillStyle = css(cc); c.fillRect(G.X(-200), y0, 2400, y1 - y0);
  // key areas (painted darker) at both ends
  c.fillStyle = css(mul(cc, 0.7));
  const keyD0 = -60, keyD1 = 140;
  c.fillRect(G.X(-200), G.Y(keyD0), 420, G.Y(keyD1) - G.Y(keyD0));
  c.fillRect(G.X(1780), G.Y(keyD0), 420, G.Y(keyD1) - G.Y(keyD0));
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.012), 'rgba(255,255,255,0.08)', 'rgba(0,0,0,0.2)');
  floorCracks(c, G, rng, 50, 'rgba(0,0,0,0.4)');
  // white lines
  const line = R.lit('#f0f0ea', 1.2);
  c.strokeStyle = line; c.lineWidth = 3;
  const P = (wx, d) => [G.X(wx), G.Y(d)];
  const poly = (pts) => { c.beginPath(); pts.forEach((p, i) => { const q = P(p[0], p[1]); if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.stroke(); };
  poly([[-200, -150], [2200, -150], [2200, 240], [-200, 240], [-200, -150]]);
  poly([[1000, -150], [1000, 240]]);
  const ell = (cx, cd, rx, rd, a0, a1) => { c.beginPath(); for (let a = a0; a <= a1 + 0.001; a += 0.05) { const q = P(cx + Math.cos(a) * rx, cd + Math.sin(a) * rd); if (a === a0) c.moveTo(q[0], q[1]); else c.lineTo(q[0], q[1]); } c.stroke(); };
  ell(1000, 45, 120, 80, 0, TAU);
  ell(-200, 45, 620, 180, -Math.PI / 2, Math.PI / 2);
  ell(2200, 45, 620, 180, Math.PI / 2, Math.PI * 1.5);
  poly([[-200, keyD0], [220, keyD0], [220, keyD1], [-200, keyD1]]);
  poly([[2200, keyD0], [1780, keyD0], [1780, keyD1], [2200, keyD1]]);
  ell(220, 45, 80, 100, -Math.PI / 2, Math.PI / 2);
  ell(1780, 45, 80, 100, Math.PI / 2, Math.PI * 1.5);
  // worn paint
  c.fillStyle = css(cc, 0.5);
  for (let i = 0; i < 300; i++) { const x = rng() * G.W, y = y0 + rng() * (y1 - y0); c.fillRect(x, y, 3 + rng() * 10, 1 + rng() * 2); }
  const wet = R.S.weather === 'rain' || R.S.weather === 'snow';
  floorPuddles(c, G, R, rng, wet ? 22 : 3);
  if (R.amb < 0.6) for (const L of R.st.lamps || []) lightPool(c, G.X(L.x * 1.05), G.Y(0), 420, 120, '#e8f0ff', 0.22);
}

const THEME_COURT = {
  floorTop: 544, vy: 240, reflect: 0.05,
  layers: (R) => [
    skyLayer({ clouds: R.S.weather === 'clear' ? 5 : 12 }),
    { id: 'far', f: 0.15, y0: 60, y1: 560, cap: 1.5, paint: (c, W, R) => { R.st.farLights = paintSkyline(c, W, R, { base: 530, hMin: 80, hMax: 330, wMin: 40, wMax: 110, col: R.litA('#1e2230'), fogAmt: 0.5, win: true, winW: 2, winH: 3, winGX: 6, winGY: 8, litP: R.amb < 0.6 ? 0.28 : 0.02, baseFog: 0.5, seed: 26, faceLit: R.amb > 0.8, dayWin: R.amb > 0.8 ? 'rgba(120,160,200,0.25)' : null }); },
      after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.farLights, t, '#ff3030', 6) },
    { id: 'tenements', f: 0.35, y0: 40, y1: 560, cap: 2, paint: (c, W, R) => {
      R.st.tenLights = paintSkyline(c, W, R, { base: 540, hMin: 160, hMax: 330, wMin: 120, wMax: 220, col: R.litA('#4a3a34'), fogAmt: 0.25, win: true, winW: 8, winH: 12, winGX: 22, winGY: 30, litP: R.amb < 0.6 ? 0.35 : 0.04, baseFog: 0.3, seed: 27, tanks: true, vary: ['#7a4a3a', '#6a5a4a', '#8a6a4a', '#5a4a4a'], faceLit: R.amb > 0.8, dayWin: R.amb > 0.8 ? 'rgba(40,50,70,0.55)' : 'rgba(10,10,16,0.5)' });
    } },
    { id: 'el', f: 0.5, y0: 100, y1: 570, cap: 2, paint: courtEl, after: courtTrain },
    { id: 'wall', f: 0.7, y0: 300, y1: 590, cap: 2.2, paint: courtWall },
    { id: 'near', f: 0.86, y0: -60, y1: 596, cap: 2.5, paint: (c, W, R) => {
      courtNear(c, W, R);
      const rng = R.rng(114);
      R.st.crowd = [makeCrowd(rng, { x0: W * 0.18, x1: W * 0.36, base: R.T.floorTop - 30, scale: 1.1, spacing: 46, col: R.lit('#0c0c10'), top: R.amb > 0.8 ? R.lit('#4a4450') : crowdTop(R, 1, 0.75), rim: css(R.P.neon[0], 0.5), rimSide: 1 }),
        makeCrowd(rng, { x0: W * 0.64, x1: W * 0.82, base: R.T.floorTop - 30, scale: 1.1, spacing: 46, col: R.lit('#0c0c10'), top: R.amb > 0.8 ? R.lit('#4a4450') : crowdTop(R, 1, 0.75), rim: css(R.P.neon[0], 0.5), rimSide: -1 })];
    }, after: (ctx, v, R, t) => {
      for (const cr of R.st.crowd) drawCrowd(ctx, cr, t, R.excite);
      if (R.amb < 0.6) { ctx.globalCompositeOperation = 'lighter'; for (const L of R.st.lamps) { const f = flick(t * 0.6, L.s * 5); glow(ctx, L.x, L.y, 120, L.col, 0.6 * f); } ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
    } },
  ],
  floor: courtFloor,
  props: ['fence', 'pole', 'bin', 'cone'],
  lightDir: { x: -0.3, y: -0.95 },
};

// ---------- FOUNDRY ----------
function foundryFar(c, W, R) {
  const rng = R.rng(121), base = 520;
  const col = R.litA('#1a1414');
  R.st.stacks = [];
  paintSkyline(c, W, R, { base, hMin: 60, hMax: 180, wMin: 60, wMax: 160, col, fogAmt: 0.45, win: false, baseFog: 0.5, seed: 28, baseGlow: '#ff5010' });
  for (let x = 40 + rng() * 100; x < W; x += 140 + rng() * 200) {
    const h = 200 + rng() * 200, w = 16 + rng() * 14;
    c.fillStyle = css(mixA(col, R.P.fog, 0.4));
    c.beginPath(); c.moveTo(x, base); c.lineTo(x + 3, base - h); c.lineTo(x + w - 3, base - h); c.lineTo(x + w, base); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.15)'; c.fillRect(x + 3, base - h + 20, w - 6, 3); c.fillRect(x + 3, base - h + 40, w - 6, 3);
    R.st.stacks.push({ x: x + w / 2, y: base - h, s: rng(), h: 240, r: 12, grow: 80, a: 0.4, rate: 0.08, drift: 110, n: 5 });
  }
}

function foundryMid(c, W, R) {
  const rng = R.rng(122), top = R.T.floorTop;
  R.st.hot = []; R.st.sparkE = [];
  const later = [];
  let x = -40;
  while (x < W) {
    const w = 360 + rng() * 300, h = 260 + rng() * 140, y = top - h;
    const col = R.litA('#2a2422');
    c.fillStyle = css(col); c.fillRect(x, y, w, h + 40);
    // saw-tooth roof
    c.beginPath(); for (let k = 0; k < w; k += 60) { c.moveTo(x + k, y); c.lineTo(x + k + 50, y - 30); c.lineTo(x + k + 50, y); } c.fill();
    c.fillStyle = 'rgba(255,255,255,0.06)'; for (let k = 0; k < w; k += 18) c.fillRect(x + k, y, 2, h);
    // glowing openings
    const ow = 120 + rng() * 80, ox = x + 40 + rng() * (w - ow - 80), oy = top - 170;
    const hw = []; for (let k = x + 20; k < x + w - 40; k += 50) hw.push(k);
    const junk = []; for (let k = 0; k < 4; k++) junk.push([ox + rng() * ow, oy + 20 + rng() * 100, 20 + rng() * 30]);
    later.push(() => {
    const g = c.createLinearGradient(0, oy, 0, top);
    g.addColorStop(0, '#ff9a30'); g.addColorStop(0.5, '#ff5a10'); g.addColorStop(1, '#a01800');
    c.fillStyle = g; c.fillRect(ox, oy, ow, 170);
    c.fillStyle = 'rgba(40,10,0,0.7)'; for (const j of junk) c.fillRect(j[0], j[1], j[2], 50);
    lightPool(c, ox + ow / 2, oy + 80, ow * 1.6, 140, '#ff6a10', 0.4);
    c.fillStyle = 'rgba(255,140,40,0.3)'; for (const k of hw) c.fillRect(k, y + 20, 30, 40);
    });
    R.st.hot.push({ x: ox + ow / 2, y: oy + 90, w: ow, s: rng() });
    R.st.sparkE.push({ x: ox + ow * 0.5, y: oy + 120, s: rng(), n: 10, spread: 200, up: 140, col: '#ffb040' });
    x += w + 40 + rng() * 100;
  }
  // gantry crane beam across
  c.fillStyle = R.lit('#3a2a1a'); c.fillRect(0, 110, W, 18);
  c.strokeStyle = R.lit('#3a2a1a'); c.lineWidth = 2; c.beginPath();
  for (let k = 0; k < W; k += 30) { c.moveTo(k, 110); c.lineTo(k + 15, 128); c.lineTo(k + 30, 110); } c.stroke();
  c.fillStyle = R.lit('#6a5a1a'); c.fillRect(0, 100, W, 10);
  c.save(); c.globalCompositeOperation = 'source-atop'; c.fillStyle = css(R.P.fog, R.S.weather === 'fog' ? 0.3 : 0.15); c.fillRect(0, -40, W, top + 80); c.restore();
  for (const f of later) f();
}

function paintScrap(c, R, x, base, w, h, rng) {
  // pile of junk silhouettes
  const cols = ['#4a3a30', '#5a4a3a', '#3a3a3e', '#6a3a24', '#2a2a2c', '#7a5a30'];
  c.fillStyle = R.lit('#1a1614');
  c.beginPath(); c.moveTo(x, base); c.quadraticCurveTo(x + w * 0.2, base - h * 0.9, x + w * 0.5, base - h); c.quadraticCurveTo(x + w * 0.8, base - h * 0.8, x + w, base); c.fill();
  for (let i = 0; i < 40; i++) {
    const u = rng(), px = x + u * w, py = base - Math.sin(u * Math.PI) * h * (0.3 + rng() * 0.7);
    c.save(); c.translate(px, py); c.rotate((rng() - 0.5) * 2);
    c.fillStyle = R.lit(pick(rng, cols)); const t = rng();
    if (t < 0.3) { c.fillRect(-30, -6, 60 + rng() * 40, 10 + rng() * 10); }
    else if (t < 0.5) { c.beginPath(); c.arc(0, 0, 12 + rng() * 12, 0, TAU); c.fill(); c.fillStyle = R.lit('#0a0a0a'); c.beginPath(); c.arc(0, 0, 6, 0, TAU); c.fill(); }
    else if (t < 0.7) { c.fillRect(-4, -40, 8, 80); }
    else { c.beginPath(); c.moveTo(-20, 10); c.lineTo(0, -20); c.lineTo(30, -6); c.lineTo(24, 14); c.fill(); }
    c.fillStyle = 'rgba(255,120,40,0.15)'; c.fillRect(-20, -8, 40, 2);
    c.restore();
  }
}

function foundryNear(c, W, R) {
  const rng = R.rng(123), top = R.T.floorTop;
  R.st.chains = []; R.st.ladle = null;
  paintScrap(c, R, -60, top + 10, 420, 230, rng);
  paintScrap(c, R, W - 380, top + 10, 440, 260, rng);
  if (R.S.variant === 'scrap') paintScrap(c, R, W * 0.4, top + 10, 300, 120, rng);
  // hazard barriers
  for (let x = 380; x < W - 380; x += 300 + rng() * 200) {
    c.fillStyle = R.lit('#202020'); c.fillRect(x, top - 40, 120, 26);
    c.save(); c.beginPath(); c.rect(x, top - 40, 120, 26); c.clip(); c.fillStyle = R.lit('#e0b020', 1.2);
    for (let k = -30; k < 150; k += 24) { c.beginPath(); c.moveTo(x + k, top - 14); c.lineTo(x + k + 12, top - 14); c.lineTo(x + k + 38, top - 40); c.lineTo(x + k + 26, top - 40); c.fill(); }
    c.restore();
    c.fillStyle = R.lit('#303030'); c.fillRect(x + 10, top - 14, 8, 20); c.fillRect(x + 102, top - 14, 8, 20);
  }
  // hanging chains anchor points
  for (let x = 200 + rng() * 200; x < W; x += 400 + rng() * 300) R.st.chains.push({ x, len: 180 + rng() * 160, s: rng() });
  // ladle (crucible) on hook pouring
  const lx = W * (0.55 + rng() * 0.15);
  R.st.ladle = { x: lx, y: 170 };
  c.fillStyle = R.lit('#2a2420'); c.fillRect(lx - 2, -80, 4, 190);
  c.beginPath(); c.moveTo(lx - 70, 110); c.lineTo(lx + 70, 110); c.lineTo(lx + 55, 190); c.lineTo(lx - 55, 190); c.closePath(); c.fill();
  c.strokeStyle = R.lit('#2a2420'); c.lineWidth = 5; c.beginPath(); c.moveTo(lx - 70, 112); c.lineTo(lx, 60); c.lineTo(lx + 70, 112); c.stroke();
  const lg = c.createLinearGradient(0, 108, 0, 120); lg.addColorStop(0, '#ffe080'); lg.addColorStop(1, '#ff6010');
  c.fillStyle = lg; c.fillRect(lx - 66, 108, 132, 6);
  c.fillStyle = 'rgba(255,90,20,0.25)'; c.fillRect(lx - 55, 120, 110, 3);
}

function foundryAfterMid(ctx, view, R, t) {
  ctx.globalCompositeOperation = 'lighter';
  for (const h of R.st.hot) { const p = 0.75 + 0.25 * Math.sin(t * 2.3 + h.s * 9) * Math.sin(t * 3.7 + h.s * 3); glow(ctx, h.x, h.y, h.w * 1.6, '#ff5a10', 0.3 * p); }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  drawSparks(ctx, R.st.sparkE, t, R.excite);
}

function foundryAfterNear(ctx, view, R, t) {
  // pouring molten stream from the ladle
  const L = R.st.ladle;
  if (L) {
    const pour = 0.5 + 0.5 * Math.sin(t * 0.35 + R.S.level);
    if (pour > 0.25) {
      const sx = L.x + 66, w = 6 * pour + 2;
      ctx.globalCompositeOperation = 'lighter';
      glow(ctx, sx + 20, 360, 200, '#ff6010', 0.35 * pour);
      ctx.globalAlpha = 1;
      if (!R._streamG || R._streamGctx !== ctx) { const g = ctx.createLinearGradient(0, 110, 0, R.T.floorTop); g.addColorStop(0, '#fff0a0'); g.addColorStop(1, '#ff5010'); R._streamG = g; R._streamGctx = ctx; }
      ctx.fillStyle = R._streamG;
      ctx.beginPath(); ctx.moveTo(sx, 112); ctx.quadraticCurveTo(sx + 24, 120, sx + 26 + Math.sin(t * 9) * 1.5, 170);
      ctx.lineTo(sx + 26 + w + Math.sin(t * 7) * 1.5, R.T.floorTop - 20); ctx.lineTo(sx + 26 - w * 0.2, R.T.floorTop - 20); ctx.lineTo(sx + 22 - w * 0.3, 170); ctx.quadraticCurveTo(sx + 16, 124, sx - 4, 116); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      drawSparks(ctx, [{ x: sx + 28, y: R.T.floorTop - 22, s: 3, n: 16, spread: 300, up: 220, life: 0.9, col: '#ffd070' }], t, R.excite);
    }
  }
  // swinging chains with hooks
  ctx.strokeStyle = 'rgba(14,10,8,0.95)'; ctx.lineWidth = 3;
  ctx.beginPath();
  for (const c of R.st.chains) {
    const a = Math.sin(t * 0.9 + c.s * 6) * 0.05;
    const ex = c.x + Math.sin(a) * c.len, ey = -80 + Math.cos(a) * c.len;
    ctx.moveTo(c.x, -80); ctx.lineTo(ex, ey);
    ctx.moveTo(ex + 8, ey); ctx.arc(ex, ey + 8, 8, 0, Math.PI * 1.2);
  }
  ctx.stroke();
}

function foundryFloor(c, R, G) {
  const rng = R.rng(908);
  const base = R.litA(R.P.floor, 1.2);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  // steel plates
  for (let d = G.dFar; d < G.dNear + 80; d += 70) {
    const y0 = G.Y(d), y1 = G.Y(d + 70);
    for (let wx = U0 + (Math.floor(d) % 2) * 60; wx < U1; wx += 140) {
      c.fillStyle = css(mul(base, 0.75 + rng() * 0.4)); c.fillRect(G.X(wx) + 1.5, y0 + 1, 137, y1 - y0 - 2);
      // diamond plate dots
      c.fillStyle = 'rgba(255,255,255,0.06)';
      for (let k = 0; k < 20; k++) c.fillRect(G.X(wx) + rng() * 136, y0 + rng() * (y1 - y0), 3, 1);
      c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(G.X(wx) + 5, y0 + 3, 2, 2); c.fillRect(G.X(wx) + 132, y0 + 3, 2, 2);
    }
  }
  // rust
  for (let i = 0; i < 90; i++) { const x = rng() * G.W, y = rng() * G.H; c.save(); c.translate(x, y); c.scale(1, 0.25 * G.S(y)); c.fillStyle = `rgba(${120 + rng() * 40},${50 + rng() * 20},20,${0.12 + rng() * 0.2})`; c.beginPath(); c.arc(0, 0, 10 + rng() * 40, 0, TAU); c.fill(); c.restore(); }
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.006), 'rgba(255,180,120,0.08)', 'rgba(0,0,0,0.2)');
  // molten channel at the back
  const cy0 = G.Y(G.dFar + 14), cy1 = G.Y(G.dFar + 34);
  c.fillStyle = '#200800'; c.fillRect(0, cy0 - 2, G.W, cy1 - cy0 + 4);
  const mg = c.createLinearGradient(0, cy0, 0, cy1); mg.addColorStop(0, '#ffd060'); mg.addColorStop(0.5, '#ff6010'); mg.addColorStop(1, '#a02000');
  c.fillStyle = mg; c.fillRect(0, cy0, G.W, cy1 - cy0);
  c.fillStyle = 'rgba(60,10,0,0.6)'; for (let i = 0; i < 400; i++) c.fillRect(rng() * G.W, cy0 + rng() * (cy1 - cy0), 6 + rng() * 30, 1.2);
  lightPool(c, G.W / 2, cy1 + 10, G.W * 0.6, 80, '#ff5010', 0.35);
  R.st.channelY = cy0;
}

function foundryFloorDyn(ctx, view, R, t) {
  // pulsing glow on the molten channel (screen space)
  const top = R.T.floorTop;
  const p = 0.6 + 0.4 * Math.sin(t * 1.7) * Math.sin(t * 2.9 + 1);
  if (!R._chanG || R._chanGctx !== ctx) { const g = ctx.createLinearGradient(0, top, 0, top + 80); g.addColorStop(0, 'rgba(255,100,20,0.35)'); g.addColorStop(1, 'rgba(255,100,20,0)'); R._chanG = g; R._chanGctx = ctx; }
  ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = p; ctx.fillStyle = R._chanG; ctx.fillRect(0, top, view.w, 80);
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

const THEME_FOUNDRY = {
  floorTop: 544, vy: 245, reflect: 0.06,
  layers: (R) => [
    skyLayer({ clouds: 14 }),
    { id: 'far', f: 0.15, y0: 60, y1: 560, cap: 1.5, paint: foundryFar, after: (ctx, v, R, t) => drawSteam(ctx, R.st.stacks, t, 0, true) },
    { id: 'mid', f: 0.45, y0: 60, y1: 580, cap: 2, paint: foundryMid, after: foundryAfterMid },
    { id: 'near', f: 0.85, y0: -90, y1: 590, cap: 2.5, paint: foundryNear, after: foundryAfterNear },
  ],
  floor: foundryFloor,
  floorDyn: foundryFloorDyn,
  front: (ctx, view, R, t) => drawEmbers(ctx, view, t, 40 + Math.round(R.excite * 30), '#ff9a40', R),
  props: ['barrel', 'chain', 'pipe', 'scrap'],
  lightDir: { x: 0.6, y: -0.6 },
};

// ---------- CASINO (boss 10) ----------
function casinoBack(c, W, R) {
  const rng = R.rng(131), top = R.T.floorTop;
  // damask wall
  const g = c.createLinearGradient(0, -100, 0, top);
  g.addColorStop(0, R.lit('#2a0408', 1.4)); g.addColorStop(0.6, R.lit('#5a0a14', 1.4)); g.addColorStop(1, R.lit('#3a0610', 1.4));
  c.fillStyle = g; c.fillRect(0, -100, W, top + 140);
  c.fillStyle = 'rgba(255,190,90,0.07)';
  for (let y = -80; y < top; y += 40) for (let x = (y / 40 % 2) * 30; x < W; x += 60) { c.beginPath(); c.moveTo(x, y - 12); c.quadraticCurveTo(x + 12, y, x, y + 12); c.quadraticCurveTo(x - 12, y, x, y - 12); c.fill(); }
  // gold pilasters and arches
  R.st.chand = []; R.st.bulbs = [];
  for (let x = 0; x < W; x += 300) {
    const pg = c.createLinearGradient(x, 0, x + 40, 0);
    pg.addColorStop(0, '#6a4a10'); pg.addColorStop(0.4, '#f0d070'); pg.addColorStop(1, '#5a3a08');
    c.fillStyle = pg; c.fillRect(x, -100, 40, top + 100);
    c.fillStyle = '#3a2404'; for (let y = -80; y < top; y += 26) c.fillRect(x + 8, y, 24, 2);
    c.strokeStyle = '#c8a040'; c.lineWidth = 6; c.beginPath(); c.arc(x + 170, 140, 130, Math.PI, 0); c.stroke();
    c.strokeStyle = '#5a3a08'; c.lineWidth = 2; c.beginPath(); c.arc(x + 170, 140, 122, Math.PI, 0); c.stroke();
  }
  // marquee sign
  const mx = W / 2 - 330, my = 10, mw = 660, mh = 130;
  c.fillStyle = '#120806'; c.fillRect(mx, my, mw, mh);
  c.strokeStyle = '#d8b050'; c.lineWidth = 5; c.strokeRect(mx + 6, my + 6, mw - 12, mh - 12);
  neonText(c, 'JADE VIPER', W / 2, my + 58, 70, '#30ff9a');
  neonText(c, 'CASINO  -  HIGH STAKES ONLY', W / 2, my + 108, 20, '#ffcc40');
  for (let x = mx + 12; x < mx + mw - 6; x += 22) { R.st.bulbs.push({ x, y: my + 2 }, { x, y: my + mh - 2 }); }
  for (let y = my + 22; y < my + mh - 10; y += 22) { R.st.bulbs.push({ x: mx + 2, y }, { x: mx + mw - 2, y }); }
  // chandeliers
  for (let x = 160; x < W; x += 620) if (Math.abs(x - W / 2) > 300) {
    R.st.chand.push({ x, y: 40 });
    c.strokeStyle = '#a08030'; c.lineWidth = 2; c.beginPath(); c.moveTo(x, -100); c.lineTo(x, 20); c.stroke();
    for (let k = 0; k < 3; k++) {
      const r = 70 - k * 20, y = 30 + k * 26;
      c.strokeStyle = '#e8c860'; c.lineWidth = 3; c.beginPath(); c.ellipse(x, y, r, r * 0.18, 0, 0, TAU); c.stroke();
      for (let a = 0; a < TAU; a += TAU / (10 - k * 2)) { const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r * 0.18; c.fillStyle = '#fff8e0'; c.beginPath(); c.arc(px, py + 8, 2.5, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,240,200,0.5)'; c.fillRect(px - 0.6, py, 1.2, 14); }
    }
    lightPool(c, x, 60, 220, 160, '#ffe0a0', 0.4);
  }
}

function casinoSlots(c, W, R) {
  const rng = R.rng(132), top = R.T.floorTop;
  R.st.slots = [];
  for (let x = -20; x < W; x += 84) {
    if (Math.abs(x + 40 - W / 2) < 170) { // roulette table in centre gap
      continue;
    }
    const sc = pick(rng, ['#6a1010', '#102a5a', '#3a1050', '#104a2a']);
    const g = c.createLinearGradient(x, 0, x + 74, 0);
    g.addColorStop(0, R.lit(mul(sc, 1.6), 1.4)); g.addColorStop(0.5, R.lit(sc, 1.4)); g.addColorStop(1, R.lit(mul(sc, 0.4), 1.4));
    c.fillStyle = g;
    c.beginPath(); c.moveTo(x, top + 6); c.lineTo(x, top - 170); c.quadraticCurveTo(x + 37, top - 200, x + 74, top - 170); c.lineTo(x + 74, top + 6); c.fill();
    c.fillStyle = '#d8b050'; c.fillRect(x, top - 172, 74, 4); c.fillRect(x, top - 64, 74, 6);
    const scr = c.createLinearGradient(0, top - 150, 0, top - 90);
    scr.addColorStop(0, '#fff8d0'); scr.addColorStop(1, '#c09040');
    c.fillStyle = scr; c.fillRect(x + 10, top - 150, 54, 56);
    c.fillStyle = '#101010'; c.fillRect(x + 27, top - 150, 2, 56); c.fillRect(x + 45, top - 150, 2, 56);
    c.font = `900 18px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let k = 0; k < 3; k++) { c.fillStyle = pick(rng, ['#d01010', '#108030', '#2030c0', '#d09000']); c.fillText(pick(rng, ['7', '$', 'X', '8', 'V']), x + 18 + k * 18, top - 122); }
    c.fillStyle = '#1a1a1a'; c.fillRect(x + 8, top - 58, 58, 20);
    c.fillStyle = '#f04040'; c.beginPath(); c.arc(x + 66, top - 120, 4, 0, TAU); c.fill(); c.fillStyle = '#c0c0c0'; c.fillRect(x + 72, top - 140, 3, 40);
    c.fillStyle = '#2a0a0a'; c.fillRect(x + 22, top - 20, 30, 26); // stool
    R.st.slots.push({ x: x + 37, y: top - 186, s: rng(), col: pick(rng, R.P.neon) });
  }
  // roulette table
  const rx = W / 2;
  c.fillStyle = '#3a1a08'; c.beginPath(); c.ellipse(rx, top - 40, 150, 26, 0, 0, TAU); c.fill();
  c.fillStyle = '#106a30'; c.beginPath(); c.ellipse(rx, top - 46, 140, 20, 0, 0, TAU); c.fill();
  c.fillStyle = '#d8b050'; c.beginPath(); c.ellipse(rx - 60, top - 48, 34, 9, 0, 0, TAU); c.fill();
  c.fillStyle = '#2a0a04'; c.fillRect(rx - 130, top - 38, 260, 44);
  // velvet ropes
  c.strokeStyle = '#a01020'; c.lineWidth = 5;
  for (let x = 0; x < W; x += 160) {
    c.fillStyle = '#e0c060'; c.fillRect(x - 3, top - 56, 6, 62); c.beginPath(); c.arc(x, top - 58, 6, 0, TAU); c.fill();
    c.beginPath(); c.moveTo(x, top - 50); c.quadraticCurveTo(x + 80, top - 20, x + 160, top - 50); c.stroke();
  }
}

function casinoFloor(c, R, G) {
  const rng = R.rng(909);
  c.fillStyle = '#5a0a14'; c.fillRect(0, 0, G.W, G.H);
  // patterned carpet in perspective
  const gold = 'rgba(230,180,70,0.55)', dark = 'rgba(30,0,4,0.5)';
  let row = 0;
  for (let d = G.dFar - 40; d < G.dNear + 60; d += 48, row++) {
    for (let wx = U0 + (row % 2) * 48; wx < U1; wx += 96) {
      const pts = [[wx, d], [wx + 48, d + 24], [wx, d + 48], [wx - 48, d + 24]];
      c.fillStyle = dark; c.beginPath(); pts.forEach((p, i) => { const x = G.X(p[0]), y = G.Y(p[1]); if (i) c.lineTo(x, y); else c.moveTo(x, y); }); c.closePath(); c.fill();
      c.strokeStyle = gold; c.lineWidth = 1.2; c.stroke();
      c.fillStyle = gold; c.beginPath(); c.arc(G.X(wx), G.Y(d + 24), 4 * G.S(G.Y(d + 24)), 0, TAU); c.fill();
    }
  }
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.008), 'rgba(255,200,120,0.05)', 'rgba(0,0,0,0.12)');
  for (const ch of R.st.chand || []) lightPool(c, G.X(ch.x * 1.1), G.Y(0), 380, 100, '#ffd890', 0.3);
  lightPool(c, G.X(1000), G.Y(G.dFar + 40), 700, 90, '#40ff9a', 0.12);
}

const THEME_CASINO = {
  floorTop: 548, vy: 250, reflect: 0.08, indoor: true,
  layers: (R) => [
    { id: 'back', f: 0.55, y0: -100, y1: 590, cap: 2.2, paint: casinoBack, after: (ctx, v, R, t) => {
      // chasing marquee bulbs
      const ph = Math.floor(t * 10);
      ctx.globalCompositeOperation = 'lighter';
      const bl = R.st.bulbs;
      for (let i = 0; i < bl.length; i++) {
        const on = (i + ph) % 3 === 0 || R.excite > 0.6;
        if (on) glow(ctx, bl[i].x, bl[i].y, 9, '#ffd060', 1);
      }
      for (const ch of R.st.chand) for (let k = 0; k < 6; k++) {
        const h = hash1(Math.floor(t * 6) + k * 17 + ch.x);
        if (h < 0.5) glow(ctx, ch.x + (hash1(h * 33) - 0.5) * 130, ch.y + hash1(h * 77) * 60, 8, '#ffffff', 0.9);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    } },
    { id: 'crowd', f: 0.68, y0: 0, y1: 0, paint: null, init: (R, W) => {
      const rng = R.rng(133);
      R.st.crowd = [makeCrowd(rng, { x0: -40, x1: W + 40, base: R.T.floorTop - 40, scale: 1.05, spacing: 60, col: '#0a0406', top: '#4a2018', rim: 'rgba(255,210,120,0.7)', rimSide: -1 })];
    }, after: (ctx, v, R, t) => { for (const cr of R.st.crowd) drawCrowd(ctx, cr, t, R.excite); } },
    { id: 'near', f: 0.8, y0: 300, y1: 598, cap: 2.5, paint: casinoSlots, after: (ctx, v, R, t) => {
      ctx.globalCompositeOperation = 'lighter';
      for (const s of R.st.slots) { const on = fract(t * (0.8 + s.s) + s.s) < 0.5 || R.excite > 0.5; if (on) glow(ctx, s.x, s.y, 26, s.col, 0.9); glow(ctx, s.x, s.y + 64, 40, '#fff0c0', 0.25); }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    } },
  ],
  floor: casinoFloor,
  props: ['stanchion', 'plant', 'pillarGold'],
  lightDir: { x: 0, y: -1 },
};

// ---------- PENTHOUSE (boss 20 / 30) ----------
function penthouseInterior(c, W, R) {
  const rng = R.rng(141), top = R.T.floorTop, throne = R.S.variant === 'throne';
  const wallc = throne ? '#3a0a10' : '#1a1620';
  // full wall
  const g = c.createLinearGradient(0, -100, 0, top);
  g.addColorStop(0, R.lit(mul(wallc, 0.6), 1.3)); g.addColorStop(1, R.lit(wallc, 1.3));
  c.fillStyle = g; c.fillRect(0, -100, W, top + 140);
  // window cut-outs
  R.st.windows = [];
  const wy0 = 20, wy1 = 440;
  for (let x = 60; x < W - 100; x += 420) {
    const ww = 340;
    c.clearRect(x, wy0, ww, wy1 - wy0);
    // glass tint and reflection
    c.fillStyle = throne ? 'rgba(80,10,0,0.12)' : 'rgba(40,60,90,0.12)'; c.fillRect(x, wy0, ww, wy1 - wy0);
    c.save(); c.beginPath(); c.rect(x, wy0, ww, wy1 - wy0); c.clip();
    c.fillStyle = 'rgba(255,255,255,0.05)';
    c.beginPath(); c.moveTo(x + 40, wy0); c.lineTo(x + 120, wy0); c.lineTo(x - 40, wy1); c.lineTo(x - 120, wy1); c.fill();
    c.beginPath(); c.moveTo(x + 200, wy0); c.lineTo(x + 230, wy0); c.lineTo(x + 70, wy1); c.lineTo(x + 40, wy1); c.fill();
    c.restore();
    // gold mullions
    const mg = c.createLinearGradient(0, wy0, 0, wy1);
    mg.addColorStop(0, '#7a5a18'); mg.addColorStop(0.5, '#e8c868'); mg.addColorStop(1, '#6a4a10');
    c.fillStyle = mg;
    c.fillRect(x - 8, wy0 - 8, ww + 16, 10); c.fillRect(x - 8, wy1 - 2, ww + 16, 12);
    c.fillRect(x - 8, wy0, 8, wy1 - wy0); c.fillRect(x + ww, wy0, 8, wy1 - wy0); c.fillRect(x + ww / 2 - 3, wy0, 6, wy1 - wy0);
    c.fillRect(x, wy0 + 140, ww, 4);
    R.st.windows.push({ x, y: wy0, w: ww, h: wy1 - wy0 });
    // curtains
    for (const side of [-1, 1]) {
      const cx = side < 0 ? x - 8 : x + ww + 8;
      const cg = c.createLinearGradient(cx - 40, 0, cx + 40, 0);
      const cc = throne ? '#8a0a14' : '#5a0a1a';
      cg.addColorStop(0, R.lit(mul(cc, 0.5), 1.3)); cg.addColorStop(0.5, R.lit(mul(cc, 1.3), 1.3)); cg.addColorStop(1, R.lit(mul(cc, 0.5), 1.3));
      c.fillStyle = cg; c.beginPath();
      c.moveTo(cx - 30, wy0 - 30); c.lineTo(cx + 30, wy0 - 30);
      c.quadraticCurveTo(cx + 10 * side + 20, wy1 * 0.6, cx + 26 * side + 10, top); c.lineTo(cx - 26 * -side - 10, top);
      c.quadraticCurveTo(cx - 20, wy1 * 0.6, cx - 30, wy0 - 30); c.fill();
      c.fillStyle = 'rgba(0,0,0,0.25)'; for (let k = -20; k < 30; k += 12) c.fillRect(cx + k, wy0 - 30, 3, top - wy0 + 30);
      c.fillStyle = '#d8b050'; c.fillRect(cx - 32, wy0 + 200, 64, 8);
    }
  }
  // lower wainscot
  const wg = c.createLinearGradient(0, wy1 + 10, 0, top);
  wg.addColorStop(0, R.lit('#2a1810', 1.4)); wg.addColorStop(1, R.lit('#120804', 1.4));
  c.fillStyle = wg; c.fillRect(0, wy1 + 10, W, top - wy1 + 40);
  c.fillStyle = '#c8a040'; c.fillRect(0, wy1 + 10, W, 4); c.fillRect(0, top - 6, W, 4);
  // ceiling soffit with cove light
  c.fillStyle = R.lit('#0e0c10', 1.3); c.fillRect(0, -100, W, 112);
  c.fillStyle = '#d8b050'; c.fillRect(0, 10, W, 3);
  lightPool(c, W / 2, 14, W * 0.7, 30, '#ffd890', 0.4);
  // gold pillars between windows
  for (let x = 20; x < W; x += 420) {
    const pg = c.createLinearGradient(x - 22, 0, x + 22, 0);
    pg.addColorStop(0, '#5a3a08'); pg.addColorStop(0.35, '#ffe490'); pg.addColorStop(0.6, '#c8a040'); pg.addColorStop(1, '#4a2a04');
    c.fillStyle = pg; c.fillRect(x - 22, -100, 44, top + 110);
    c.fillStyle = 'rgba(0,0,0,0.2)'; for (let k = -16; k < 20; k += 8) c.fillRect(x + k, -100, 2, top + 110);
    c.fillStyle = '#e8c868'; c.fillRect(x - 30, top - 30, 60, 30); c.fillRect(x - 30, 10, 60, 18);
  }
  // centrepiece
  const cx = W / 2;
  if (throne) {
    // dais + throne
    c.fillStyle = '#2a0608'; c.fillRect(cx - 260, top - 30, 520, 36);
    c.fillStyle = '#c8a040'; c.fillRect(cx - 260, top - 30, 520, 3);
    c.fillStyle = '#3a0a0c'; c.fillRect(cx - 200, top - 56, 400, 28); c.fillStyle = '#c8a040'; c.fillRect(cx - 200, top - 56, 400, 3);
    const tg = c.createLinearGradient(cx - 90, 0, cx + 90, 0);
    tg.addColorStop(0, '#6a4a10'); tg.addColorStop(0.4, '#ffe080'); tg.addColorStop(1, '#5a3a08');
    c.fillStyle = tg; c.beginPath();
    c.moveTo(cx - 90, top - 56); c.lineTo(cx - 90, top - 240); c.lineTo(cx - 60, top - 300); c.lineTo(cx - 30, top - 270); c.lineTo(cx, top - 330); c.lineTo(cx + 30, top - 270); c.lineTo(cx + 60, top - 300); c.lineTo(cx + 90, top - 240); c.lineTo(cx + 90, top - 56); c.closePath(); c.fill();
    c.fillStyle = '#7a0a14'; c.fillRect(cx - 62, top - 230, 124, 120); c.fillRect(cx - 80, top - 116, 160, 24);
    c.fillStyle = '#ff2040'; c.beginPath(); c.arc(cx, top - 280, 8, 0, TAU); c.fill();
    R.st.braziers = [{ x: cx - 300, y: top - 120 }, { x: cx + 300, y: top - 120 }];
    for (const b of R.st.braziers) {
      c.fillStyle = '#1a1008'; c.fillRect(b.x - 6, b.y, 12, top - b.y);
      c.fillStyle = '#c8a040'; c.beginPath(); c.moveTo(b.x - 34, b.y - 20); c.lineTo(b.x + 34, b.y - 20); c.lineTo(b.x + 16, b.y + 6); c.lineTo(b.x - 16, b.y + 6); c.fill();
      lightPool(c, b.x, b.y - 40, 260, 220, '#ff6010', 0.35);
    }
  } else {
    // bar shelf with glowing bottles + crest
    c.fillStyle = '#100a06'; c.fillRect(cx - 200, top - 150, 400, 150);
    c.fillStyle = '#c8a040'; c.fillRect(cx - 204, top - 154, 408, 5);
    for (let k = 0; k < 2; k++) for (let x = cx - 190; x < cx + 190; x += 14) {
      const bc = pick(rng, ['#40ff90', '#ffb040', '#ff4060', '#80c0ff', '#e0e0a0']);
      c.fillStyle = css(bc, 0.85); c.fillRect(x, top - 140 + k * 50 + 10, 8, 30); c.fillRect(x + 2.5, top - 140 + k * 50, 3, 12);
    }
    lightPool(c, cx, top - 100, 260, 120, '#ffd890', 0.3);
    c.fillStyle = '#5a1a08'; c.fillRect(cx - 230, top - 50, 460, 56);
    c.fillStyle = '#e8c868'; c.fillRect(cx - 230, top - 50, 460, 4);
    // crest on wall above
    c.save(); c.translate(cx, 120);
    c.fillStyle = '#e8c868'; c.beginPath(); c.moveTo(-50, -40); c.lineTo(50, -40); c.lineTo(50, 10); c.quadraticCurveTo(50, 50, 0, 70); c.quadraticCurveTo(-50, 50, -50, 10); c.closePath(); c.fill();
    c.fillStyle = '#5a0a14'; c.font = `900 60px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('K', 0, 10);
    c.restore();
  }
  // potted palms at sides
  for (const px of [W * 0.12, W * 0.88]) {
    c.fillStyle = '#c8a040'; c.beginPath(); c.moveTo(px - 30, top - 70); c.lineTo(px + 30, top - 70); c.lineTo(px + 22, top); c.lineTo(px - 22, top); c.fill();
    c.strokeStyle = R.lit('#1a4a2a', 1.4); c.lineWidth = 5; c.lineCap = 'round';
    for (let k = 0; k < 9; k++) { const a = -Math.PI / 2 + (k - 4) * 0.3; c.beginPath(); c.moveTo(px, top - 70); c.quadraticCurveTo(px + Math.cos(a) * 60, top - 70 + Math.sin(a) * 120, px + Math.cos(a) * 110, top - 70 + Math.sin(a) * 90 + 50); c.stroke(); }
  }
}

function penthouseAfter(ctx, view, R, t) {
  if (R.S.weather === 'rain') {
    // rain sliding down the glass
    ctx.strokeStyle = 'rgba(200,220,255,0.35)'; ctx.lineWidth = 1.2; ctx.beginPath();
    for (const w of R.st.windows) {
      for (let i = 0; i < 26; i++) {
        const h = hash1(i * 7.3 + w.x), sp = 30 + hash1(i * 3.1) * 70;
        const x = w.x + h * w.w, y = w.y + fract(t * sp / w.h + h * 3) * w.h;
        ctx.moveTo(x, y); ctx.lineTo(x + Math.sin(y * 0.05) * 2, y - 10 - h * 20);
      }
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(210,230,255,0.3)';
    ctx.beginPath();
    for (const w of R.st.windows) for (let i = 0; i < 40; i++) { const x = w.x + hash1(i * 1.7 + w.x * 0.1) * w.w, y = w.y + hash1(i * 2.9 + w.x) * w.h; ctx.rect(x, y, 1.6, 2.4); }
    ctx.fill();
  }
  if (R.st.braziers) for (const b of R.st.braziers) drawFlame(ctx, b.x, b.y - 18, 34, t, b.x * 0.01);
}

function marbleFloor(c, R, G, o = {}) {
  const rng = R.rng(910);
  const throne = R.S.variant === 'throne';
  const a = throne ? '#3a0a0e' : '#e8e2d8', b = throne ? '#1a0406' : '#141218';
  let row = 0;
  for (let d = G.dFar - 20; d < G.dNear + 60; d += 80, row++) {
    const y0 = G.Y(d), y1 = G.Y(d + 80);
    let col = row % 2;
    for (let wx = U0; wx < U1; wx += 160, col++) {
      const cc = col % 2 ? a : b;
      const g = c.createLinearGradient(G.X(wx), y0, G.X(wx + 160), y1);
      g.addColorStop(0, R.lit(mul(cc, 1.05), 1.3)); g.addColorStop(1, R.lit(mul(cc, 0.85), 1.3));
      c.fillStyle = g; c.fillRect(G.X(wx), y0, 160, y1 - y0);
    }
  }
  // veins
  c.lineWidth = 0.8;
  for (let i = 0; i < 260; i++) {
    let x = rng() * G.W, y = rng() * G.H;
    c.strokeStyle = rng() < 0.5 ? 'rgba(120,110,100,0.25)' : 'rgba(255,255,255,0.12)';
    c.beginPath(); c.moveTo(x, y);
    for (let k = 0; k < 6; k++) { x += 10 + rng() * 30; y += (rng() - 0.5) * 6 * G.S(y); c.lineTo(x, y); }
    c.stroke();
  }
  // gold inlay strips
  c.fillStyle = 'rgba(220,180,80,0.8)';
  for (let d = G.dFar - 20; d < G.dNear + 60; d += 80) { const y = G.Y(d); c.fillRect(0, y - 0.5, G.W, 1.2); }
  for (let wx = U0; wx < U1; wx += 160) c.fillRect(G.X(wx) - 0.6, 0, 1.2, G.H);
  // red carpet runner for the throne room
  if (throne) {
    c.fillStyle = 'rgba(150,10,20,0.85)'; c.beginPath(); c.moveTo(G.X(850), 0); c.lineTo(G.X(1150), 0); c.lineTo(G.X(1150), G.H); c.lineTo(G.X(850), G.H); c.fill();
    c.fillStyle = 'rgba(230,180,70,0.9)'; c.fillRect(G.X(850), 0, 4, G.H); c.fillRect(G.X(1146), 0, 4, G.H);
  }
}

const THEME_PENTHOUSE = {
  floorTop: 548, vy: 250, reflect: 0.3,
  layers: (R) => [
    skyLayer({ clouds: R.S.weather === 'clear' ? 6 : 14, sunY: 330, sunR: 70 }),
    { id: 'far', f: 0.1, y0: 60, y1: 500, cap: 1.5, paint: (c, W, R) => { R.st.farLights = paintSkyline(c, W, R, { base: 470, hMin: 60, hMax: 260, wMin: 20, wMax: 60, col: R.litA('#181c2c'), fogAmt: 0.5, win: true, winW: 1.5, winH: 2, winGX: 4, winGY: 5, litP: R.amb < 0.6 ? 0.4 : 0.15, baseFog: 0.6, baseGlow: '#ff9050', seed: 29 }); } },
    { id: 'mid', f: 0.25, y0: -60, y1: 500, cap: 2, paint: (c, W, R) => { R.st.midLights = paintSkyline(c, W, R, { base: 480, hMin: 160, hMax: 480, wMin: 60, wMax: 140, col: R.litA('#141826'), fogAmt: 0.3, win: true, winW: 3, winH: 5, winGX: 8, winGY: 12, litP: R.amb < 0.6 ? 0.35 : 0.12, baseFog: 0.5, neon: 0.3, seed: 30, gap: 80 }); },
      after: (ctx, v, R, t) => drawBlinkers(ctx, R.st.midLights, t, '#ff3030', 9) },
    { id: 'near', f: 0.85, y0: -100, y1: 600, cap: 2.5, paint: penthouseInterior, after: penthouseAfter },
  ],
  floor: marbleFloor,
  props: ['plant', 'pillarGold', 'stanchion'],
  lightDir: { x: 0.2, y: -0.98 },
};

// ---------- SUMMIT (megaboss 40) ----------
function summitClouds(c, W, R) {
  const rng = R.rng(151);
  // heavy storm clouds lit from below by the burning city
  for (let i = 0; i < 30; i++) {
    let cx = rng() * W; const cy = -60 + rng() * 260, cw = 300 + rng() * 400;
    if (Math.abs(cx - W * 0.62) < 260 && cy > 40 && i % 4) cx = (cx + W * 0.45) % W;
    for (let j = 0; j < 14; j++) {
      const px = cx + (rng() - 0.5) * cw, py = cy + (rng() - 0.5) * cw * 0.12, pr = cw * (0.08 + rng() * 0.1);
      c.save(); c.translate(px, py); c.scale(1.7, 0.6);
      const g = c.createRadialGradient(0, pr * 0.4, 0, 0, 0, pr);
      g.addColorStop(0, 'rgba(120,30,16,0.55)'); g.addColorStop(0.5, 'rgba(24,8,10,0.6)'); g.addColorStop(1, 'rgba(10,4,6,0)');
      c.fillStyle = g; c.fillRect(-pr, -pr, pr * 2, pr * 2); c.restore();
    }
  }
}

function summitCity(c, W, R) {
  const rng = R.rng(152), base = 560;
  R.st.fires = []; R.st.plumes = [];
  R.st.farLights = paintSkyline(c, W, R, { base, hMin: 40, hMax: 260, wMin: 30, wMax: 90, col: [24, 10, 12], fogAmt: 0.25, win: true, winW: 2, winH: 3, winGX: 6, winGY: 8, litP: 0.12, baseFog: 0.2, baseGlow: '#ff4a10', seed: 31 });
  // fire hotspots baked glow
  c.save(); c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 14; i++) {
    const x = rng() * W, y = base - 20 - rng() * 140;
    lightPool(c, x, y, 60 + rng() * 80, 40 + rng() * 50, '#ff5a10', 0.5);
    R.st.fires.push({ x, y, s: rng(), sz: 10 + rng() * 14 });
    if (R.st.plumes.length < 5 && rng() < 0.6) R.st.plumes.push({ x, y: y - 10, s: rng(), h: 340, r: 18, grow: 90, a: 0.55, rate: 0.05, drift: 120, n: 5 });
  }
  c.restore();
}

function summitTowers(c, W, R) {
  const rng = R.rng(153), top = R.T.floorTop;
  R.st.towerLights = [];
  let x = -20;
  while (x < W) {
    const w = 120 + rng() * 120, h = 160 + rng() * 260, y = top + 40 - h;
    const centre = x + w > W * 0.36 && x < W * 0.64;
    if (rng() < 0.6 && !centre) {
      const g = c.createLinearGradient(x, 0, x + w, 0);
      g.addColorStop(0, '#1a0c0e'); g.addColorStop(0.5, '#120a0c'); g.addColorStop(1, '#080406');
      c.fillStyle = g; c.fillRect(x, y, w, h);
      c.fillStyle = 'rgba(255,90,30,0.3)'; c.fillRect(x, y, 2, h);
      const fg = c.createLinearGradient(0, top + 40, 0, top - 200);
      fg.addColorStop(0, 'rgba(255,80,20,0.35)'); fg.addColorStop(1, 'rgba(255,80,20,0)');
      c.fillStyle = fg; c.fillRect(x, top - 200, w, 240);
      // spire
      c.fillStyle = '#0c0608'; c.beginPath(); c.moveTo(x + w * 0.35, y); c.lineTo(x + w * 0.5, y - 120 - rng() * 100); c.lineTo(x + w * 0.65, y); c.fill();
      R.st.towerLights.push({ x: x + w * 0.5, y: y - 110, s: rng() });
      for (let wy = y + 12; wy < top; wy += 18) for (let wx = x + 8; wx < x + w - 8; wx += 12) if (rng() < 0.12) { c.fillStyle = rng() < 0.5 ? 'rgba(255,140,60,0.6)' : 'rgba(255,220,160,0.4)'; c.fillRect(wx, wy, 5, 7); }
    }
    x += w + 60 + rng() * 200;
  }
}

function summitNear(c, W, R) {
  const rng = R.rng(154), top = R.T.floorTop;
  R.st.pad = []; R.st.wreckFire = null; R.st.flood = [];
  // railing at the helipad edge
  c.fillStyle = '#1a1416'; c.fillRect(0, top - 6, W, 50);
  c.fillStyle = '#3a2c2a'; c.fillRect(0, top - 60, W, 5); c.fillRect(0, top - 34, W, 3);
  for (let x = 0; x < W; x += 60) c.fillRect(x, top - 60, 5, 60);
  c.fillStyle = 'rgba(255,120,50,0.4)'; c.fillRect(0, top - 60, W, 1.5);
  // floodlight towers
  for (const fx of [W * 0.08, W * 0.92]) {
    c.fillStyle = '#100a0c'; c.fillRect(fx - 5, 80, 10, top - 80);
    c.strokeStyle = '#100a0c'; c.lineWidth = 2; c.beginPath();
    for (let y = 100; y < top - 40; y += 40) { c.moveTo(fx - 14, y); c.lineTo(fx + 14, y + 40); c.moveTo(fx + 14, y); c.lineTo(fx - 14, y + 40); } c.stroke();
    c.fillRect(fx - 40, 70, 80, 18);
    for (let k = 0; k < 4; k++) { c.fillStyle = '#0a0606'; c.fillRect(fx - 38 + k * 20, 52, 16, 18); c.fillStyle = '#fff4e0'; c.fillRect(fx - 36 + k * 20, 66, 12, 3); }
    R.st.flood.push({ x: fx, y: 66 });
  }
  // helicopter wreck at one side
  const hx = W * 0.22 + rng() * 60;
  c.save(); c.translate(hx, top - 30); c.rotate(-0.12);
  c.fillStyle = '#141012'; c.beginPath(); c.ellipse(0, 0, 90, 34, 0, 0, TAU); c.fill();
  c.fillRect(70, -12, 140, 14); c.fillRect(200, -40, 10, 40);
  c.fillStyle = 'rgba(120,160,200,0.25)'; c.beginPath(); c.ellipse(-40, -8, 40, 22, 0, Math.PI, TAU); c.fill();
  c.strokeStyle = '#141012'; c.lineWidth = 5; c.beginPath(); c.moveTo(0, -34); c.lineTo(-150, -70); c.moveTo(0, -34); c.lineTo(110, -90); c.stroke();
  c.fillStyle = 'rgba(255,90,30,0.25)'; c.fillRect(-90, 4, 180, 3);
  c.restore();
  R.st.wreckFire = { x: hx + 30, y: top - 50 };
  // antenna mast with warning light
  const mx = W * 0.75;
  c.fillStyle = '#0c0808'; c.fillRect(mx, -100, 6, top - 40);
  c.strokeStyle = '#0c0808'; c.lineWidth = 1; c.beginPath();
  for (let y = -80; y < top - 80; y += 30) { c.moveTo(mx - 10, y); c.lineTo(mx + 16, y + 30); c.moveTo(mx + 16, y); c.lineTo(mx - 10, y + 30); } c.stroke();
  R.st.towerLights.push({ x: mx + 3, y: -102, s: 0.2 }, { x: mx + 3, y: 160, s: 0.7 });
  // wind sock pole
  R.st.sock = { x: W * 0.62, y: top - 190 };
  c.fillStyle = '#1a1214'; c.fillRect(R.st.sock.x - 2, R.st.sock.y, 4, 190);
}

function summitFloor(c, R, G) {
  const rng = R.rng(911);
  const base = R.litA('#5a5258', 1.6);
  c.fillStyle = css(base); c.fillRect(0, 0, G.W, G.H);
  speckle(c, G, rng, Math.floor(G.W * G.H * 0.012), 'rgba(255,200,160,0.06)', 'rgba(0,0,0,0.25)');
  c.strokeStyle = 'rgba(0,0,0,0.35)'; c.lineWidth = 1.2; c.beginPath();
  for (let wx = U0; wx < U1; wx += 200) { c.moveTo(G.X(wx), 0); c.lineTo(G.X(wx), G.H); }
  for (let d = G.dFar + 30; d < G.dNear; d += 120) { const y = G.Y(d); c.moveTo(0, y); c.lineTo(G.W, y); }
  c.stroke();
  floorCracks(c, G, rng, 60, 'rgba(0,0,0,0.45)');
  // helipad circle + H
  const P = (wx, d) => [G.X(wx), G.Y(d)];
  c.strokeStyle = 'rgba(240,200,40,0.85)';
  for (const [r, lw] of [[640, 10], [600, 4]]) {
    c.lineWidth = lw; c.beginPath();
    for (let a = 0; a <= TAU + 0.01; a += 0.03) { const q = P(1000 + Math.cos(a) * r, 30 + Math.sin(a) * r * 0.32); if (a === 0) c.moveTo(q[0], q[1]); else c.lineTo(q[0], q[1]); }
    c.stroke();
  }
  c.fillStyle = 'rgba(240,240,230,0.85)';
  const quad = (pts) => { c.beginPath(); pts.forEach((p, i) => { const q = P(p[0], p[1]); if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.closePath(); c.fill(); };
  quad([[860, -60], [920, -60], [920, 130], [860, 130]]);
  quad([[1080, -60], [1140, -60], [1140, 130], [1080, 130]]);
  quad([[920, 25], [1080, 25], [1080, 55], [920, 55]]);
  // scorch marks
  for (let i = 0; i < 14; i++) { const x = G.X(rng() * 2200 - 100), y = rng() * G.H; c.save(); c.translate(x, y); c.scale(1, 0.25 * G.S(y)); const g = c.createRadialGradient(0, 0, 0, 0, 0, 60 + rng() * 60); g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(-120, -120, 240, 240); c.restore(); }
  floorPuddles(c, G, R, rng, 20);
  lightPool(c, G.W / 2, G.Y(G.dFar), G.W * 0.5, 60, '#ff5010', 0.25);
  // perimeter light positions (for blinking)
  R.st.padLights = [];
  for (let a = 0; a < TAU; a += TAU / 24) R.st.padLights.push({ wx: 1000 + Math.cos(a) * 640, d: 30 + Math.sin(a) * 205, s: a / TAU });
}

function summitFloorDyn(ctx, view, R, t) {
  // blinking pad perimeter lights (projected)
  const vy = R.T.vy, k = FLOOR_Y - vy, cx = view.w / 2;
  ctx.globalCompositeOperation = 'lighter';
  for (const L of R.st.padLights) {
    const s = ZP / (ZP - L.d), y = vy + k * s;
    if (y < R.T.floorTop || y > VIEW_H + 20) continue;
    const x = cx + (L.wx - view.camX) * s;
    if (x < -20 || x > view.w + 20) continue;
    const on = fract(t * 0.8 - L.s) < 0.25;
    glow(ctx, x, y, (on ? 16 : 6) * s, on ? '#ffd040' : '#ff6020', on ? 1 : 0.5);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
}

function lightningState(R, t) {
  if (R._lt === t) return R._ls;
  const per = R.S.theme === 'summit' ? 3.4 : 7;
  const n = Math.floor(t / per), off = hash1(n * 3.3 + R.S.level) * (per - 1);
  const dt = t - n * per - off;
  let a = 0;
  if (hash1(n * 1.7 + R.S.level * 3) < (R.S.theme === 'summit' ? 0.85 : 0.5) && dt >= 0 && dt < 0.6) {
    a = dt < 0.08 ? 1 : dt < 0.16 ? 0.3 : dt < 0.24 ? 0.85 : Math.max(0, 1 - (dt - 0.24) / 0.36) * 0.6;
  }
  R._lt = t; R._ls = { a, seed: n, x: hash1(n * 9.1) };
  return R._ls;
}

function drawBolt(ctx, x, y0, y1, seed, a) {
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = `rgba(200,220,255,${a})`; ctx.lineWidth = 2.5; ctx.lineJoin = 'round';
  const pts = [];
  let px = x, py = y0;
  pts.push([px, py]);
  let i = 0;
  while (py < y1) { i++; px += (hash1(seed * 13 + i) - 0.5) * 50; py += 18 + hash1(seed * 7 + i) * 26; pts.push([px, py]); }
  for (const w of [10, 2.5]) {
    ctx.lineWidth = w; ctx.strokeStyle = w > 3 ? `rgba(140,160,255,${a * 0.25})` : `rgba(235,240,255,${a})`;
    ctx.beginPath(); pts.forEach((p, j) => (j ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    for (let b = 0; b < 3; b++) { const s = pts[2 + b * 3]; if (!s) break; ctx.moveTo(s[0], s[1]); let bx = s[0], by = s[1]; for (let k = 0; k < 5; k++) { bx += (hash1(seed + b * 5 + k) - 0.3) * 40; by += 20; ctx.lineTo(bx, by); } }
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
}

const THEME_SUMMIT = {
  floorTop: 546, vy: 235, reflect: 0.18,
  layers: (R) => [
    skyLayer({ f: 0.03, moon: true, moonR: 200, moonY: 230, moonCol: '#ffb070', moonGlow: 0.5, maria: 0.05, celFrac: 0.62, clouds: 0, after: (ctx, view, R, t, L) => {
      const ls = lightningState(R, t);
      if (ls.a > 0) drawBolt(ctx, 200 + ls.x * (L.LW - 400), -150, 380 + ls.x * 100, ls.seed, ls.a);
    }}),
    { id: 'clouds', f: 0.08, y0: -150, y1: 360, cap: 1, paint: summitClouds, after: (ctx, view, R, t, L) => {
      const ls = lightningState(R, t);
      if (ls.a > 0) { ctx.globalCompositeOperation = 'lighter'; glow(ctx, 200 + ls.x * (L.LW - 400), 60, 420, '#8090ff', ls.a * 0.5); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
    } },
    { id: 'city', f: 0.15, y0: 200, y1: 580, cap: 1.5, paint: summitCity, after: (ctx, view, R, t) => {
      drawSteam(ctx, R.st.plumes, t, 0, true);
      ctx.globalCompositeOperation = 'lighter';
      for (const f of R.st.fires) glow(ctx, f.x, f.y, f.sz * 4, '#ff6010', 0.45 + 0.25 * Math.sin(t * 5 + f.s * 20));
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    } },
    { id: 'towers', f: 0.35, y0: -100, y1: 590, cap: 2, paint: summitTowers, after: (ctx, view, R, t) => drawBlinkers(ctx, R.st.towerLights, t, '#ff2020', 12) },
    { id: 'near', f: 0.85, y0: -110, y1: 596, cap: 2.5, paint: summitNear, after: (ctx, view, R, t) => {
      drawBlinkers(ctx, R.st.towerLights.slice(-2), t, '#ff2020', 16);
      if (R.st.wreckFire) { drawFlame(ctx, R.st.wreckFire.x, R.st.wreckFire.y, 46, t, 1); drawFlame(ctx, R.st.wreckFire.x - 50, R.st.wreckFire.y + 10, 30, t, 2); }
      // wind sock
      const s = R.st.sock; const wv = Math.sin(t * 3) * 0.15;
      ctx.fillStyle = '#e05020';
      ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + 70, s.y + 6 + wv * 30); ctx.lineTo(s.x + 70, s.y + 16 + wv * 30); ctx.lineTo(s.x, s.y + 24); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#e8e0d0'; ctx.fillRect(s.x + 22, s.y + 2 + wv * 10, 12, 20);
      // floodlight beams
      ctx.globalCompositeOperation = 'lighter';
      for (const f of R.st.flood) glow(ctx, f.x, f.y, 90, '#fff0d0', 0.6);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    } },
  ],
  floor: summitFloor,
  floorDyn: summitFloorDyn,
  front: (ctx, view, R, t) => drawEmbers(ctx, view, t, 60 + Math.round(R.excite * 40), '#ff8a30', R),
  post: (ctx, view, R, t) => {
    const ls = lightningState(R, t);
    if (ls.a > 0.05) { ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = `rgba(150,160,255,${(ls.a * 0.22).toFixed(3)})`; ctx.fillRect(0, 0, view.w, VIEW_H); ctx.globalCompositeOperation = 'source-over'; }
  },
  props: ['railing', 'pole', 'antenna'],
  lightDir: { x: 0.3, y: -0.95 },
};

const THEMES = {
  alley: THEME_ALLEY, market: THEME_MARKET, subway: THEME_SUBWAY, docks: THEME_DOCKS, rooftop: THEME_ROOFTOP,
  garage: THEME_GARAGE, court: THEME_COURT, foundry: THEME_FOUNDRY, casino: THEME_CASINO, penthouse: THEME_PENTHOUSE, summit: THEME_SUMMIT,
};

// ---------------------------------------------------------------------------
// foreground props (parallax 1.3, blurred by rendering at low resolution)
// ---------------------------------------------------------------------------

function paintProp(c, type, R, rng) {
  // origin at bottom-centre, y grows up negative; returns {w,h}
  const dark = R.lit('#060608'), mid = R.lit('#16161a'), rim = css(R.rim, 0.55);
  switch (type) {
    case 'pole': {
      c.fillStyle = dark; c.fillRect(-9, -900, 18, 900);
      c.fillStyle = rim; c.fillRect(-9, -900, 3, 900);
      c.fillStyle = mid; c.fillRect(-60, -620, 120, 40);
      c.fillStyle = R.lit('#204a20', 1.2); c.fillRect(-56, -616, 112, 32);
      c.fillStyle = R.lit('#e0e0e0', 1.2); c.font = `900 22px ${SIGN_FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(pick(rng, ['5TH ST', 'KILN AVE', 'DOCK RD', 'MAIN']), 0, -600);
      return { w: 130, h: 900 };
    }
    case 'pillar': case 'pillarGold': {
      const gold = type === 'pillarGold';
      const g = c.createLinearGradient(-50, 0, 50, 0);
      g.addColorStop(0, gold ? '#3a2404' : css(R.litA('#1a1a1e'))); g.addColorStop(0.3, gold ? '#c8a040' : css(R.litA('#3a3a40'))); g.addColorStop(1, gold ? '#1a1002' : '#050506');
      c.fillStyle = g; c.fillRect(-50, -900, 100, 900);
      return { w: 110, h: 900 };
    }
    case 'bin': {
      const g = c.createLinearGradient(-40, 0, 40, 0);
      g.addColorStop(0, rim); g.addColorStop(0.15, mid); g.addColorStop(1, dark);
      c.fillStyle = g; c.beginPath(); c.moveTo(-40, 0); c.lineTo(-44, -120); c.lineTo(44, -120); c.lineTo(40, 0); c.fill();
      c.fillStyle = dark; c.fillRect(-48, -130, 96, 12);
      c.fillStyle = 'rgba(255,255,255,0.08)'; for (let k = -30; k < 40; k += 16) c.fillRect(k, -116, 3, 110);
      return { w: 100, h: 135 };
    }
    case 'bags': { paintBags(c, R, -60, 0, 5, rng); c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(-80, -60, 160, 60); return { w: 160, h: 60 }; }
    case 'crate': {
      c.fillStyle = R.lit('#3a2a18'); c.fillRect(-70, -110, 140, 110);
      c.strokeStyle = R.lit('#1a1208'); c.lineWidth = 8; c.strokeRect(-66, -106, 132, 102); c.beginPath(); c.moveTo(-66, -106); c.lineTo(66, -4); c.stroke();
      c.fillStyle = rim; c.fillRect(-70, -110, 140, 3);
      return { w: 150, h: 115 };
    }
    case 'fence': {
      c.fillStyle = dark; c.fillRect(-160, -260, 8, 260); c.fillRect(152, -260, 8, 260); c.fillRect(-160, -262, 320, 6);
      c.strokeStyle = 'rgba(10,10,14,0.9)'; c.lineWidth = 2.5; c.beginPath();
      for (let x = -160 - 260; x < 160; x += 22) { c.moveTo(x, -256); c.lineTo(x + 256, 0); c.moveTo(x + 256, -256); c.lineTo(x, 0); }
      c.save(); c.beginPath(); c.rect(-156, -256, 312, 256); c.clip(); c.stroke(); c.restore();
      return { w: 330, h: 265 };
    }
    case 'cone': {
      c.fillStyle = R.lit('#d05010', 1.3); c.beginPath(); c.moveTo(-26, -6); c.lineTo(0, -90); c.lineTo(26, -6); c.fill();
      c.fillStyle = R.lit('#e0e0e0', 1.3); c.fillRect(-18, -46, 36, 10);
      c.fillStyle = dark; c.fillRect(-36, -8, 72, 8);
      return { w: 80, h: 95 };
    }
    case 'bollard': {
      c.fillStyle = dark; c.fillRect(-30, -90, 60, 90); c.beginPath(); c.ellipse(0, -90, 40, 16, 0, 0, TAU); c.fill();
      c.fillStyle = rim; c.fillRect(-30, -90, 4, 90);
      c.strokeStyle = R.lit('#4a3a20'); c.lineWidth = 6; c.beginPath(); c.moveTo(-40, -60); c.quadraticCurveTo(-120, 0, -200, -20); c.stroke();
      return { w: 260, h: 110 };
    }
    case 'rope': {
      c.fillStyle = dark; c.fillRect(-12, -240, 24, 240);
      c.strokeStyle = R.lit('#802020', 1.2); c.lineWidth = 7;
      for (let k = 0; k < 3; k++) { c.beginPath(); c.moveTo(-200, -200 + k * 60); c.lineTo(0, -210 + k * 60); c.stroke(); }
      return { w: 220, h: 250 };
    }
    case 'pipe': {
      c.fillStyle = dark; c.fillRect(-16, -900, 32, 900);
      c.fillStyle = rim; c.fillRect(-16, -900, 3, 900);
      for (let y = -800; y < 0; y += 160) c.fillRect(-22, y, 44, 10);
      return { w: 50, h: 900 };
    }
    case 'antenna': {
      c.fillStyle = dark; c.fillRect(-5, -900, 10, 900);
      c.strokeStyle = dark; c.lineWidth = 3; c.beginPath();
      for (let y = -860; y < 0; y += 70) { c.moveTo(-30, y); c.lineTo(30, y + 70); c.moveTo(30, y); c.lineTo(-30, y + 70); } c.stroke();
      return { w: 70, h: 900 };
    }
    case 'vent': {
      c.fillStyle = mid; c.fillRect(-60, -100, 120, 100); c.fillStyle = dark; for (let k = -50; k < 55; k += 14) c.fillRect(k, -90, 7, 80);
      c.fillStyle = rim; c.fillRect(-60, -100, 120, 3);
      return { w: 130, h: 105 };
    }
    case 'tire': {
      c.fillStyle = dark; for (let k = 0; k < 3; k++) { c.beginPath(); c.ellipse(0, -24 - k * 40, 70, 22, 0, 0, TAU); c.fill(); }
      c.strokeStyle = rim; c.lineWidth = 2; c.beginPath(); c.ellipse(0, -104, 70, 22, 0, Math.PI, TAU); c.stroke();
      return { w: 150, h: 130 };
    }
    case 'barrel': {
      const g = c.createLinearGradient(-44, 0, 44, 0);
      g.addColorStop(0, 'rgba(255,120,40,0.5)'); g.addColorStop(0.2, mid); g.addColorStop(1, dark);
      c.fillStyle = g; c.fillRect(-44, -130, 88, 130);
      c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(-44, -100, 88, 6); c.fillRect(-44, -40, 88, 6);
      return { w: 100, h: 135 };
    }
    case 'chain': {
      c.strokeStyle = dark; c.lineWidth = 7;
      for (let y = -900; y < -200; y += 22) { c.beginPath(); c.ellipse((y / 22) % 2 ? 0 : 0, y, 8, 13, 0, 0, TAU); c.stroke(); }
      c.beginPath(); c.arc(0, -170, 26, 0, Math.PI * 1.3); c.stroke();
      return { w: 70, h: 900 };
    }
    case 'scrap': { paintScrap(c, R, -150, 0, 300, 140, rng); return { w: 320, h: 150 }; }
    case 'stanchion': {
      c.fillStyle = '#2a1a04'; c.fillRect(-6, -120, 12, 120); c.beginPath(); c.arc(0, -124, 12, 0, TAU); c.fill(); c.fillRect(-30, -8, 60, 8);
      c.strokeStyle = '#4a0408'; c.lineWidth = 10; c.beginPath(); c.moveTo(0, -110); c.quadraticCurveTo(-110, -50, -220, -110); c.stroke();
      return { w: 240, h: 140 };
    }
    case 'plant': {
      c.fillStyle = '#2a1a04'; c.beginPath(); c.moveTo(-50, -110); c.lineTo(50, -110); c.lineTo(36, 0); c.lineTo(-36, 0); c.fill();
      c.strokeStyle = '#04100a'; c.lineWidth = 10; c.lineCap = 'round';
      for (let k = 0; k < 9; k++) { const a = -Math.PI / 2 + (k - 4) * 0.32; c.beginPath(); c.moveTo(0, -110); c.quadraticCurveTo(Math.cos(a) * 100, -110 + Math.sin(a) * 200, Math.cos(a) * 180, -110 + Math.sin(a) * 120 + 90); c.stroke(); }
      return { w: 380, h: 330 };
    }
    case 'railing': {
      c.fillStyle = dark; c.fillRect(-200, -160, 400, 10); c.fillRect(-200, -90, 400, 6);
      for (let x = -200; x <= 200; x += 80) c.fillRect(x - 5, -160, 10, 160);
      c.fillStyle = 'rgba(255,100,40,0.4)'; c.fillRect(-200, -160, 400, 2);
      return { w: 420, h: 170 };
    }
    default: return { w: 10, h: 10 };
  }
}

// ---------------------------------------------------------------------------
// renderer
// ---------------------------------------------------------------------------

export class StageRenderer {
  constructor(stage) {
    if (typeof stage === 'number') stage = stageForLevel(stage);
    this.stage = stage;
    this.S = stage;
    this.T = THEMES[stage.theme] || THEME_ALLEY;
    this.P = stage.palette;
    this.excite = 0;
    this._key = '';
    this._layers = null;
    this._floor = null;
    this._props = null;
    this._vig = null;
    const tint = TOD_TINT[stage.timeOfDay] || TOD_TINT.night;
    const wk = stage.weather === 'rain' ? 0.82 : stage.weather === 'fog' ? 0.95 : stage.weather === 'storm' ? 0.85 : 1;
    this.tint = tint.map((v) => v * wk);
    this.amb = { night: 0.18, dusk: 0.45, dawn: 0.6, day: 1, storm: 0.12 }[stage.timeOfDay] || 0.3;
    if (this.T.indoor) this.amb = Math.min(this.amb, 0.3);
    this.neonOn = !!(this.amb < 0.8 || this.T.indoor);
    this.winCols = ['#ffd27f', '#ffe9b0', '#ffc070', '#a8d8ff', '#fff4d8'];
    this.rim = rgb(stage.palette.neon[0]);
    if (stage.timeOfDay === 'day') this.rim = [255, 244, 220];
    if (stage.timeOfDay === 'dusk' && !this.T.indoor) this.rim = mixA(stage.palette.neon[0], '#ff9a50', 0.6);
    if (stage.theme === 'foundry') this.rim = [255, 120, 40];
    if (stage.theme === 'casino' || stage.theme === 'penthouse') this.rim = [255, 214, 120];
    if (stage.theme === 'summit') this.rim = [255, 100, 50];
    this.st = { neon: [] };
  }

  rng(k) { return mulberry32((this.S.level * 7919 + k * 104729) >>> 0); }
  litA(col, k = 1) { const c = rgb(col); return [c[0] * this.tint[0] * k, c[1] * this.tint[1] * k, c[2] * this.tint[2] * k]; }
  lit(col, k = 1) { return css(this.litA(col, k)); }
  off(view, f) { const span = Math.max(0, WORLD_W - view.w); return clamp(view.camX - view.w / 2, 0, span) * f; }

  floorTint() {
    const t = this.S.theme;
    if (t === 'penthouse') return 'rgba(10,6,4,0.55)';
    if (t === 'foundry') return 'rgba(20,4,0,0.6)';
    return this.S.timeOfDay === 'day' ? 'rgba(10,14,24,0.5)' : 'rgba(0,0,6,0.6)';
  }
  lightDir() {
    const d = this.T.lightDir || { x: 0, y: -1 };
    const l = Math.hypot(d.x, d.y) || 1;
    return { x: d.x / l, y: d.y / l };
  }
  rimColor() { return css(this.rim); }

  dispose() {
    if (this._layers) for (const L of this._layers) freeCanvas(L.canvas);
    if (this._floor) freeCanvas(this._floor.canvas);
    if (this._props) for (const p of this._props) freeCanvas(p.canvas);
    freeCanvas(this._vig); freeCanvas(this._trainCar); freeCanvas(this._elCar); freeCanvas(this._lantern); freeCanvas(this._shaft);
    this._layers = this._floor = this._props = this._vig = null;
    this._trainCar = this._elCar = this._lantern = this._shaft = null;
    this._key = '';
  }

  _ensure(view) {
    const scale = view.scale || 1;
    const key = Math.round(view.w) + '|' + scale.toFixed(3);
    if (key === this._key && this._layers) return;
    this.dispose();
    this._key = key;
    this.st = { neon: [] };
    this.rsNear = clamp(Math.min(scale, 2.5), 0.25, 2.5);
    const layers = this.T.layers(this);
    for (const L of layers) {
      const LW = Math.max(view.w, view.w + (WORLD_W - view.w) * L.f) + 8;
      L.LW = LW;
      if (L.init) L.init(this, LW);
      if (!L.paint) continue;
      const H = L.y1 - L.y0;
      let rs = Math.min(scale, L.cap || 2.5, 2600 / H, 16000 / LW);
      rs = Math.max(0.2, rs);
      L.rs = rs;
      L.canvas = makeCanvas(LW * rs, H * rs);
      const c = L.canvas.getContext('2d');
      c.scale(rs, rs); c.translate(0, -L.y0);
      CUR_RS = rs;
      L.paint(c, LW, this, L);
      CUR_RS = 1;
    }
    this._layers = layers;
    this._nearLayer = layers.find((l) => l.id === 'near' && l.canvas) || null;
    this._buildFloor(scale);
    this._buildProps(scale);
    this._buildOverlay();
  }

  // one low-res canvas holding every static full-screen overlay (fog tint, rain haze,
  // heat bloom, vignette) so the front pass costs a single full-screen blit
  _buildOverlay() {
    const OW = 320, OH = 200; // maps to view.w x (VIEW_H + 80), starting at y = -40
    this._vig = makeCanvas(OW, OH);
    const vc = this._vig.getContext('2d');
    const Y = (y) => ((y + 40) / (VIEW_H + 80)) * OH;
    const w = this.S.weather, fogc = this.P.fog, T = this.T;
    let fk = 0;
    if (w === 'fog') fk = T.indoor ? 0.5 : 0.75; else if (w === 'snow') fk = 0.25; else if (w === 'clear' && this.S.timeOfDay !== 'day' && !T.indoor) fk = 0.12;
    if (fk > 0) {
      const g = vc.createLinearGradient(0, Y(260), 0, Y(VIEW_H));
      g.addColorStop(0, css(fogc, 0)); g.addColorStop(0.5, css(fogc, 0.26 * fk)); g.addColorStop(1, css(fogc, 0.1 * fk));
      vc.fillStyle = g; vc.fillRect(0, Y(260), OW, OH);
    }
    if ((w === 'rain' || w === 'storm') && !T.indoor) {
      const g = vc.createLinearGradient(0, 0, 0, OH); g.addColorStop(0, 'rgba(140,150,180,0.08)'); g.addColorStop(0.7, 'rgba(140,150,180,0.03)'); g.addColorStop(1, 'rgba(140,150,180,0.1)');
      vc.fillStyle = g; vc.fillRect(0, 0, OW, OH);
    }
    if (w === 'heat') {
      const g = vc.createLinearGradient(0, Y(300), 0, Y(VIEW_H)); g.addColorStop(0, 'rgba(255,150,60,0)'); g.addColorStop(1, 'rgba(255,150,60,0.12)');
      vc.fillStyle = g; vc.fillRect(0, Y(300), OW, OH);
    }
    const g = vc.createRadialGradient(OW / 2, OH * 0.46, OH * 0.2, OW / 2, OH / 2, OW * 0.6);
    const vs = this.S.boss !== 'none' ? 0.62 : 0.5;
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.6, 'rgba(0,0,0,0.08)'); g.addColorStop(1, `rgba(0,0,0,${vs})`);
    vc.save(); vc.scale(1, 0.62); vc.fillStyle = g; vc.fillRect(0, 0, OW, OH / 0.62); vc.restore();
  }

  _buildFloor(scale) {
    const top = this.T.floorTop, H = VIEW_H - top + 40, W = U1 - U0;
    const rs = clamp(Math.min(scale, 2, 15000 / W), 0.2, 2);
    const cv = makeCanvas(W * rs, H * rs);
    const c = cv.getContext('2d'); c.scale(rs, rs);
    CUR_RS = rs;
    const G = floorGeom(this, W, H);
    this.T.floor(c, this, G);
    // snow cover
    if (this.S.weather === 'snow' && !this.T.indoor) {
      const rng = this.rng(77);
      c.fillStyle = 'rgba(214,222,240,0.22)'; c.fillRect(0, 0, W, H);
      for (let i = 0; i < 140; i++) {
        const x = rng() * W, y = rng() * H, r = 60 + rng() * 160;
        c.save(); c.translate(x, y); c.scale(1, 0.22 * G.S(y));
        const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
        g.addColorStop(0, 'rgba(230,236,250,0.3)'); g.addColorStop(1, 'rgba(230,236,250,0)');
        c.fillStyle = g; c.fillRect(-r, -r, r * 2, r * 2); c.restore();
      }
      const sg = c.createLinearGradient(0, 0, 0, 30);
      sg.addColorStop(0, 'rgba(220,228,245,0.7)'); sg.addColorStop(1, 'rgba(220,228,245,0)');
      c.fillStyle = sg; c.fillRect(0, 0, W, 30);
    }
    if (this.S.weather === 'rain' || this.S.weather === 'storm') {
      // wet darkening + sheen
      c.fillStyle = 'rgba(0,0,10,0.18)'; c.fillRect(0, 0, W, H);
    }
    // far fade into the backdrop
    const fadeCol = this.T.indoor ? '#000000' : this.P.fog;
    const fg = c.createLinearGradient(0, 0, 0, 60);
    fg.addColorStop(0, css(mixA(fadeCol, '#000000', 0.3), 0.75)); fg.addColorStop(1, css(fadeCol, 0));
    c.fillStyle = fg; c.fillRect(0, 0, W, 60);
    // near darkening
    const ng = c.createLinearGradient(0, H - 140, 0, H);
    ng.addColorStop(0, 'rgba(0,0,0,0)'); ng.addColorStop(1, 'rgba(0,0,0,0.35)');
    c.fillStyle = ng; c.fillRect(0, H - 140, W, 140);
    CUR_RS = 1;
    this._floor = { canvas: cv, rs, H, W };
    // ripple spots (wet levels)
    const wet = this.S.weather === 'rain' || this.S.weather === 'storm';
    this._ripples = [];
    if (wet) { const rng = this.rng(78); for (let i = 0; i < 26; i++) this._ripples.push({ wx: rng() * 2400 - 200, d: G.dFar + 20 + rng() * (G.dNear - G.dFar - 40), s: rng() }); }
  }

  _buildProps(scale) {
    const types = this.T.props || ['pole'];
    const rng = this.rng(500);
    const list = [];
    const slots = [140 + rng() * 120, 1740 + rng() * 120, 600 + rng() * 200, 1250 + rng() * 200];
    for (let i = 0; i < slots.length; i++) {
      const TALL = ['pole', 'pillar', 'pillarGold', 'pipe', 'antenna', 'chain', 'plant', 'fence', 'rope', 'railing'];
      const tallT = types.filter((t) => TALL.includes(t)), lowT = types.filter((t) => !TALL.includes(t));
      const type = (i < 2 && tallT.length && (rng() < 0.7 || !lowT.length)) ? pick(rng, tallT) : pick(rng, lowT.length ? lowT : ['bags']);
      if (i >= 2 && rng() < 0.4) continue;
      const pr = clamp(scale * 0.3, 0.12, 0.6);
      // measure by painting into a scratch canvas sized generously
      const W = 460, H = 920;
      const cv = makeCanvas(W * pr, H * pr);
      const c = cv.getContext('2d'); c.scale(pr, pr); c.translate(W / 2, H);
      const flip = rng() < 0.5 ? -1 : 1;
      c.scale(flip, 1);
      const size = paintProp(c, type, this, rng);
      // trim to the prop's bounds so the per-frame blit only touches what is drawn
      const tw = Math.min(W, size.w + 60), th = Math.min(H, size.h + 30);
      const tcv = makeCanvas(tw * pr, th * pr);
      tcv.getContext('2d').drawImage(cv, (W - tw) / 2 * pr, (H - th) * pr, tw * pr, th * pr, 0, 0, tw * pr, th * pr);
      freeCanvas(cv);
      list.push({ canvas: tcv, W: tw, H: th, wx: slots[i], type, size, edge: i === 0 ? -1 : i === 1 ? 1 : 0, sxEdge: 10 + rng() * 50, sink: (i >= 2 ? 20 + rng() * 60 : 10 + rng() * 20), alpha: i >= 2 ? 1 : 0.92 });
    }
    this._props = list;
  }

  _drawLayer(ctx, L, view, t) {
    const off = this.off(view, L.f);
    const dy = -(view.camY || 0) * L.f;
    if (L.canvas) {
      const vis0 = Math.max(0, off), vis1 = Math.min(L.LW, off + view.w);
      if (vis1 > vis0) {
        const sx = vis0 * L.rs, sw = (vis1 - vis0) * L.rs;
        ctx.drawImage(L.canvas, sx, 0, Math.min(sw, L.canvas.width - sx), L.canvas.height, vis0 - off, L.y0 + dy, vis1 - vis0, L.y1 - L.y0);
      }
    }
    if (L.after) {
      ctx.save(); ctx.translate(-off, dy);
      L.after(ctx, view, this, t, L);
      ctx.restore();
    }
  }

  _drawFloor(ctx, view, t) {
    const F = this._floor, T = this.T;
    const top = T.floorTop, vy = T.vy, k = FLOOR_Y - vy;
    const dy = -(view.camY || 0);
    const cx = view.w / 2, camX = view.camX;
    const scale = view.scale || 1;
    const step = clamp(2 / scale, 0.75, 4);
    const yEnd = VIEW_H - dy + 1;
    ctx.save(); ctx.translate(0, dy);
    let y = top;
    const cw = F.canvas.width, ch = F.canvas.height;
    while (y < yEnd) {
      const h = Math.min(step, yEnd - y);
      const s = (y + h * 0.5 - vy) / k;
      let wl = camX - cx / s - 4, wr = camX + cx / s + 4;
      if (wl < U0) wl = U0; if (wr > U1) wr = U1;
      const sy = (y - top) * F.rs;
      if (sy >= ch) break;
      const sh = Math.min(h * F.rs, ch - sy);
      ctx.drawImage(F.canvas, (wl - U0) * F.rs, sy, Math.min((wr - wl) * F.rs, cw), sh, cx + (wl - camX) * s, y, (wr - wl) * s, h + 0.6);
      y += h;
    }
    // reflections of the near layer on wet / polished floors
    let refl = T.reflect || 0;
    if (this.S.weather === 'rain' || this.S.weather === 'storm') refl += 0.22;
    if (this.S.weather === 'snow') refl *= 0.5;
    const NL = this._nearLayer;
    if (refl > 0.07 && NL) {
      ctx.save();
      ctx.beginPath(); ctx.rect(0, top, view.w, VIEW_H - top + Math.abs(dy)); ctx.clip();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = Math.min(0.6, refl);
      const off = this.off(view, NL.f);
      const sq = 0.75;
      ctx.translate(0, top * (1 + sq)); ctx.scale(1, -sq);
      const vis0 = Math.max(0, off), vis1 = Math.min(NL.LW, off + view.w);
      if (vis1 > vis0) ctx.drawImage(NL.canvas, vis0 * NL.rs, 0, (vis1 - vis0) * NL.rs, NL.canvas.height, vis0 - off, NL.y0, vis1 - vis0, NL.y1 - NL.y0);
      ctx.restore();
    }
    // ripples
    if (this._ripples && this._ripples.length) {
      ctx.strokeStyle = 'rgba(200,215,255,0.35)'; ctx.lineWidth = 1; ctx.beginPath();
      for (const r of this._ripples) {
        const s = ZP / (ZP - r.d), yy = vy + k * s;
        const x = cx + (r.wx - camX) * s;
        if (x < -40 || x > view.w + 40) continue;
        const age = fract(t * 1.3 + r.s * 7);
        const rad = (3 + age * 22) * s;
        ctx.moveTo(x + rad, yy); ctx.ellipse(x, yy, rad, rad * 0.25 * s, 0, 0, TAU);
      }
      ctx.globalAlpha = 0.8; ctx.stroke(); ctx.globalAlpha = 1;
    }
    if (T.floorDyn) T.floorDyn(ctx, view, this, t);
    ctx.restore();
  }

  drawBack(ctx, view) {
    this._ensure(view);
    const t = view.t || 0;
    ctx.save();
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    // only the band above the first layer can be uncovered (camera shift); layers cover the rest
    ctx.fillStyle = this.T.indoor ? '#000' : this.P.sky[0]; ctx.fillRect(0, -300, view.w, 300);
    for (const L of this._layers) this._drawLayer(ctx, L, view, t);
    this._drawFloor(ctx, view, t);
    ctx.restore();
  }

  drawFront(ctx, view) {
    this._ensure(view);
    const t = view.t || 0;
    ctx.save();
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    if (this.T.front) this.T.front(ctx, view, this, t);
    this._drawProps(ctx, view);
    this._drawWeather(ctx, view, t);
    if (this.T.post) this.T.post(ctx, view, this, t);
    else if (this.S.weather === 'rain' && (this.S.theme === 'docks' || this.S.theme === 'rooftop')) {
      const ls = lightningState(this, t);
      if (ls.a > 0.05) { ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = `rgba(170,180,255,${(ls.a * 0.15).toFixed(3)})`; ctx.fillRect(0, 0, view.w, VIEW_H); ctx.globalCompositeOperation = 'source-over'; }
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(this._vig, 0, -40, view.w, VIEW_H + 80);
    ctx.restore();
  }

  _drawProps(ctx, view) {
    const dy = -(view.camY || 0) * PROP_PAR;
    const cx = view.w / 2;
    for (const p of this._props) {
      // edge props sit at the screen border when the camera reaches that end of the arena
      let wx = p.wx;
      if (p.edge < 0) wx = cx + (p.sxEdge - cx) / PROP_PAR;
      else if (p.edge > 0) wx = (WORLD_W - cx) + (view.w - p.sxEdge - cx) / PROP_PAR;
      const sx = cx + (wx - view.camX) * PROP_PAR;
      const half = p.W / 2;
      if (sx + half < 0 || sx - half > view.w) continue;
      const base = VIEW_H + p.sink + dy;
      ctx.globalAlpha = p.alpha;
      ctx.drawImage(p.canvas, sx - half, base - p.H, p.W, p.H);
    }
    ctx.globalAlpha = 1;
  }

  _drawWeather(ctx, view, t) {
    const w = this.S.weather, T = this.T;
    const W = view.w;
    if (T.indoor) {
      if (w === 'fog') this._drawFog(ctx, view, t, 0.45);
      return;
    }
    if (w === 'rain' || w === 'storm') {
      const heavy = w === 'storm' ? 1.5 : 1;
      const n = Math.round(W * 0.11 * heavy);
      const slant = 0.18;
      ctx.lineCap = 'butt';
      for (let layer = 0; layer < 2; layer++) {
        const par = layer ? 1.2 : 0.7, len = layer ? 34 : 18, sp = layer ? 1500 : 1000;
        ctx.strokeStyle = layer ? 'rgba(200,215,240,0.32)' : 'rgba(180,195,230,0.22)';
        ctx.lineWidth = layer ? 1.6 : 1;
        ctx.beginPath();
        const cnt = layer ? Math.round(n * 0.4) : n;
        for (let i = 0; i < cnt; i++) {
          const h1 = hash1(i * 1.37 + layer * 50), h2 = hash1(i * 7.91 + layer * 20);
          const v = sp * (0.85 + h2 * 0.3);
          const y = ((h1 * 900 + t * v) % 900) - 120;
          const x = (((h2 * (W + 200) + y * slant - view.camX * par) % (W + 200)) + W + 200) % (W + 200) - 100;
          ctx.moveTo(x, y); ctx.lineTo(x - slant * len, y - len);
        }
        ctx.stroke();
      }
      // splashes
      const top = T.floorTop;
      ctx.strokeStyle = 'rgba(210,220,250,0.45)'; ctx.lineWidth = 1; ctx.beginPath();
      const fr = Math.floor(t * 24);
      for (let i = 0; i < 22; i++) {
        const h1 = hash1(fr * 13 + i * 3.3), h2 = hash1(fr * 7 + i * 1.9);
        const x = h1 * W, y = top + 10 + h2 * (VIEW_H - top - 10);
        const r = 2 + (y - top) * 0.03;
        ctx.moveTo(x - r, y); ctx.quadraticCurveTo(x - r * 0.5, y - r * 1.5, x, y - r * 0.5); ctx.moveTo(x + r, y); ctx.quadraticCurveTo(x + r * 0.5, y - r * 1.5, x, y - r * 0.5);
      }
      ctx.stroke();
    } else if (w === 'snow') {
      const n = Math.round(W * 0.12);
      ctx.fillStyle = 'rgba(245,248,255,0.85)';
      for (let layer = 0; layer < 3; layer++) {
        ctx.beginPath();
        const par = 0.6 + layer * 0.35, size = 1.2 + layer * 1.1, fall = 40 + layer * 35;
        const cnt = Math.round(n * (layer === 2 ? 0.3 : 0.5));
        for (let i = 0; i < cnt; i++) {
          const h1 = hash1(i * 2.17 + layer * 31), h2 = hash1(i * 5.3 + layer * 11), h3 = hash1(i * 9.7 + layer);
          const y = ((h1 * 800 + t * fall * (0.7 + h3 * 0.6)) % 800) - 60;
          const x = (((h2 * (W + 200) + Math.sin(t * (0.6 + h3) + i) * 26 + t * 18 - view.camX * par) % (W + 200)) + W + 200) % (W + 200) - 100;
          ctx.moveTo(x + size, y); ctx.arc(x, y, size, 0, TAU);
        }
        ctx.globalAlpha = 0.55 + layer * 0.2; ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else if (w === 'fog') {
      this._drawFog(ctx, view, t, 0.75);
    } else if (w === 'heat') {
      // heat shimmer bands + dust motes + warm bloom
      ctx.strokeStyle = 'rgba(255,235,200,0.05)'; ctx.lineWidth = 3; ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const y = VIEW_H - fract(t * 0.12 + i / 9) * 300;
        ctx.moveTo(0, y);
        for (let x = 0; x <= W; x += 40) ctx.lineTo(x, y + Math.sin(x * 0.02 + t * 3 + i) * 4);
      }
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,230,190,0.5)'; ctx.beginPath();
      for (let i = 0; i < 50; i++) {
        const x = ((hash1(i * 3.3) * (W + 100) + t * 12 - view.camX * 0.9) % (W + 100) + W + 100) % (W + 100) - 50;
        const y = 200 + hash1(i * 7.1) * 500 + Math.sin(t + i) * 10;
        ctx.rect(x, y, 1.5, 1.5);
      }
      ctx.fill();
    }
  }

  _drawFog(ctx, view, t, k) {
    const fb = fogBandSprite();
    const W = view.w;
    // drifting bands (white sprite, tinted by low alpha over the fog colour)
    for (let b = 0; b < 2; b++) {
      const bw = 1400, bh = 260 + b * 80;
      const x0 = -fract((t * (14 + b * 10) + view.camX * (0.9 + b * 0.25)) / bw) * bw;
      const y = 380 + b * 120;
      ctx.globalAlpha = k * (0.55 - b * 0.15);
      for (let x = x0; x < W; x += bw) ctx.drawImage(fb, x, y - bh / 2, bw, bh);
    }
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------------------
// preview thumbnails
// ---------------------------------------------------------------------------

const _previewCache = new Map();
export function drawStagePreview(ctx, stage, w, h, t = 0) {
  if (typeof stage === 'number') stage = stageForLevel(stage);
  if (!stage || !(w > 0) || !(h > 0)) return;
  let r = _previewCache.get(stage.id);
  if (!r) {
    r = new StageRenderer(stage);
    _previewCache.set(stage.id, r);
    if (_previewCache.size > 48) {
      const firstKey = _previewCache.keys().next().value;
      const old = _previewCache.get(firstKey); _previewCache.delete(firstKey); old.dispose();
    }
  } else { _previewCache.delete(stage.id); _previewCache.set(stage.id, r); }
  let dev = 1;
  if (ctx.getTransform) { const m = ctx.getTransform(); dev = Math.hypot(m.a, m.b) || 1; }
  const scale = h / VIEW_H;
  const vw = w / scale;
  const view = { w: vw, scale: Math.max(0.1, scale * dev), camX: Math.max(vw / 2, Math.min(WORLD_W - vw / 2, WORLD_W / 2)), camY: 0, t: t || 0 };
  if (vw > WORLD_W) view.camX = vw / 2;
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
  ctx.scale(scale, scale);
  r.drawBack(ctx, view);
  r.drawFront(ctx, view);
  ctx.restore();
}
