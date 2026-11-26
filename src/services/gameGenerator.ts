/**
 * INFRA Multi-Genre Game Generation Pipeline
 * Classifies requested game concepts into distinct genres, extracts mechanics & controls,
 * and generates complete, responsive, playable HTML5 Canvas games with keyboard, mouse,
 * and mobile touch controls, pause/restart, score progression, and Web Audio SFX.
 *
 * Snake is NEVER the default game template—it is only generated when explicitly requested.
 */

export type GameGenre =
  | 'threejs_3d'
  | 'racing'
  | 'minecraft_survival'
  | 'platformer'
  | 'shooter'
  | 'puzzle'
  | 'horror'
  | 'snake';

export interface GeneratedGameSpec {
  genre: GameGenre;
  title: string;
  controlsSummary: string;
  mechanicsSummary: string[];
  htmlCode: string;
}

export function classifyGameGenre(prompt: string): GameGenre {
  const lower = prompt.toLowerCase();

  if (/\b(3d|three\.?js|webgl|orbit|voxel\s*3d|3d\s*runner|3d\s*rac)/i.test(lower)) {
    return 'threejs_3d';
  }
  if (/\bsnake\b/.test(lower)) {
    return 'snake';
  }
  if (/\b(rac(e|ing)|car|highway|drift|f1|drive|speed|moto)\b/.test(lower)) {
    return 'racing';
  }
  if (/\b(minecraft|survival|craft(ing)?|voxel|mine|block\s*world|sandbox\s*survival)\b/.test(lower)) {
    return 'minecraft_survival';
  }
  if (/\b(platform(er)?|jump|mario|side.?scroll|parkour|runner)\b/.test(lower)) {
    return 'platformer';
  }
  if (/\b(shoot(er|ing)?|space|galaga|invader|laser|arcade\s*ship|defender|bullet)\b/.test(lower)) {
    return 'shooter';
  }
  if (/\b(puzzle|2048|tile|match|memory|sudoku|logic|maze\s*puzzle)\b/.test(lower)) {
    return 'puzzle';
  }
  if (/\b(horror|scary|flashlight|ghost|darkness|haunted|spooky|escape\s*dark)\b/.test(lower)) {
    return 'horror';
  }

  // Generic "create a game" defaults to Platformer (never Snake)
  return 'platformer';
}

const SHARED_AUDIO_HELPER = `
const AudioSys = {
  ctx: null, muted: false,
  init() { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); },
  beep(freq = 440, dur = 0.08, type = 'sine', vol = 0.08) {
    if (this.muted) return;
    try {
      this.init();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(vol, this.ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + dur);
      o.connect(g); g.connect(this.ctx.destination);
      o.start(); o.stop(this.ctx.currentTime + dur);
    } catch(e) {}
  }
};`;

const SHARED_GAME_STYLES = `
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; -webkit-user-select: none; }
  body { background: #09090b; color: #f4f4f5; font-family: system-ui, -apple-system, sans-serif; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; padding: 10px; overflow: hidden; }
  .hud { width: 100%; max-width: 480px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; background: #141418; border: 1px solid #27272c; border-radius: 12px; margin-bottom: 8px; font-size: 13px; }
  .hud-stats { display: flex; gap: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .hud-actions { display: flex; gap: 6px; }
  .btn { background: #27272c; color: #fff; border: 1px solid #3f3f46; padding: 5px 10px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .btn:hover { background: #3f3f46; }
  .btn-primary { background: #4285f4; border-color: #4285f4; }
  canvas { background: #111115; border: 1px solid #27272c; border-radius: 12px; max-width: 100%; height: auto; touch-action: none; display: block; }
  .touch-bar { width: 100%; max-width: 480px; display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 8px; }
  .t-btn { flex: 1; min-height: 44px; background: #18181d; border: 1px solid #2e2e36; color: #fff; border-radius: 10px; font-weight: 700; font-size: 15px; cursor: pointer; display: flex; align-items: center; justify-content: center; }
  .t-btn:active { background: #4285f4; }
  .hint { font-size: 11px; color: #a1a1aa; margin-top: 6px; text-align: center; }
`;

function buildRacingGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Turbo Highway Racer</title>
<style>${SHARED_GAME_STYLES}</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Score: <b id="score" style="color:#4ade80">0</b></span>
      <span>Speed: <b id="speed" style="color:#60a5fa">120</b> km/h</span>
      <span>Level: <b id="level" style="color:#c084fc">1</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="pauseBtn">Pause</button>
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">Restart</button>
    </div>
  </div>
  <canvas id="game" width="420" height="360"></canvas>
  <div class="touch-bar">
    <button class="t-btn" id="leftBtn">◀ Left</button>
    <button class="t-btn" id="boostBtn">⚡ Boost</button>
    <button class="t-btn" id="rightBtn">Right ▶</button>
  </div>
  <div class="hint">Controls: Arrow Left/Right or A/D to Steer · Space/Up for Boost · P to Pause</div>
<script>
${SHARED_AUDIO_HELPER}
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
const lanes = [85, 165, 245, 325];
let state = {};
function reset() {
  state = { lane: 1, x: lanes[1], targetX: lanes[1], y: 280, score: 0, speed: 4.5, boost: false, paused: false, over: false, enemies: [], stripeY: 0, spawnTick: 0 };
  updateHud();
}
function updateHud() {
  document.getElementById('score').textContent = Math.floor(state.score);
  document.getElementById('speed').textContent = Math.floor((state.speed + (state.boost ? 3 : 0)) * 28);
  document.getElementById('level').textContent = 1 + Math.floor(state.score / 500);
}
function moveLane(dir) {
  if (state.over || state.paused) return;
  state.lane = Math.max(0, Math.min(3, state.lane + dir));
  state.targetX = lanes[state.lane];
  AudioSys.beep(320, 0.05, 'triangle', 0.05);
}
window.addEventListener('keydown', e => {
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') moveLane(-1);
  if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') moveLane(1);
  if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w') { e.preventDefault(); state.boost = true; }
  if (e.key === 'p' || e.key === 'P') togglePause();
  if (e.key === 'r' || e.key === 'R') reset();
});
window.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w') state.boost = false; });
document.getElementById('leftBtn').onclick = () => moveLane(-1);
document.getElementById('rightBtn').onclick = () => moveLane(1);
const boostBtn = document.getElementById('boostBtn');
boostBtn.onmousedown = boostBtn.ontouchstart = (e) => { e.preventDefault(); state.boost = true; };
boostBtn.onmouseup = boostBtn.ontouchend = () => { state.boost = false; };
function togglePause() { state.paused = !state.paused; document.getElementById('pauseBtn').textContent = state.paused ? 'Resume' : 'Pause'; }
document.getElementById('pauseBtn').onclick = togglePause;
document.getElementById('restartBtn').onclick = reset;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

function drawCar(x, y, color, isPlayer) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect(x - 18, y - 30, 36, 60, 8); ctx.fill();
  ctx.fillStyle = '#09090b';
  ctx.fillRect(x - 13, y - 15, 26, 16);
  ctx.fillStyle = isPlayer ? '#fef08a' : '#ef4444';
  ctx.fillRect(x - 14, isPlayer ? y - 30 : y + 26, 8, 4);
  ctx.fillRect(x + 6, isPlayer ? y - 30 : y + 26, 8, 4);
}
function loop() {
  requestAnimationFrame(loop);
  if (state.paused || state.over) return;
  const spd = state.speed + (state.boost ? 3.5 : 0);
  state.x += (state.targetX - state.x) * 0.25;
  state.score += spd * 0.25;
  state.speed = Math.min(11, 4.5 + state.score / 800);
  state.stripeY = (state.stripeY + spd * 2) % 40;
  if (++state.spawnTick > Math.max(22, 55 - spd * 3)) {
    state.spawnTick = 0;
    const laneIdx = Math.floor(Math.random() * 4);
    const colors = ['#ef4444', '#f59e0b', '#a855f7', '#ec4899'];
    state.enemies.push({ x: lanes[laneIdx], y: -40, spd: spd * 0.65, color: colors[laneIdx] });
  }
  // Render road
  ctx.fillStyle = '#18181b'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#27272a'; ctx.fillRect(45, 0, 330, canvas.height);
  ctx.fillStyle = '#facc15'; ctx.fillRect(45, 0, 4, canvas.height); ctx.fillRect(371, 0, 4, canvas.height);
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  for (let lx of [125, 205, 285]) {
    for (let y = state.stripeY - 40; y < canvas.height; y += 40) ctx.fillRect(lx - 2, y, 4, 22);
  }
  drawCar(state.x, state.y, state.boost ? '#38bdf8' : '#3b82f6', true);
  for (let i = state.enemies.length - 1; i >= 0; i--) {
    const en = state.enemies[i];
    en.y += en.spd;
    drawCar(en.x, en.y, en.color, false);
    if (Math.abs(en.x - state.x) < 28 && Math.abs(en.y - state.y) < 52) {
      state.over = true;
      AudioSys.beep(140, 0.3, 'sawtooth', 0.12);
      ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 24px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('CRASHED! Score: ' + Math.floor(state.score), canvas.width/2, canvas.height/2);
      ctx.font = '14px sans-serif'; ctx.fillStyle = '#93c5fd';
      ctx.fillText('Press R or Click Restart', canvas.width/2, canvas.height/2 + 30);
    }
    if (en.y > canvas.height + 50) state.enemies.splice(i, 1);
  }
  updateHud();
}
reset(); requestAnimationFrame(loop);
</script>
</body></html>`;

  return {
    genre: 'racing',
    title: 'Turbo Highway Racer',
    controlsSummary: 'Arrow Keys / A-D to change lanes, Space / Boost button for Nitro, P to Pause, R to Restart',
    mechanicsSummary: ['4-lane highway traffic dodging', 'Dynamic speed scaling & nitro boost', 'Level progression & collision detection', 'Synthesized audio feedback'],
    htmlCode
  };
}

function buildMinecraftSurvivalGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BlockCraft 2D Survival</title>
<style>${SHARED_GAME_STYLES}
  .hotbar { display: flex; gap: 6px; margin-top: 6px; width: 100%; max-width: 480px; }
  .slot { flex: 1; padding: 6px; border-radius: 8px; background: #18181d; border: 2px solid #2e2e36; color: #fff; font-size: 11px; text-align: center; cursor: pointer; }
  .slot.active { border-color: #4ade80; background: #1e293b; }
</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Health: <b id="hp" style="color:#f87171">100</b></span>
      <span>Mode: <b id="modeLabel" style="color:#4ade80">Mine / Place</b></span>
      <span>Time: <b id="dayTime" style="color:#facc15">Day</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="craftBtn">Craft Torch</button>
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">New World</button>
    </div>
  </div>
  <canvas id="game" width="448" height="288"></canvas>
  <div class="hotbar" id="hotbar"></div>
  <div class="touch-bar">
    <button class="t-btn" id="leftBtn">◀</button>
    <button class="t-btn" id="jumpBtn">▲ Jump</button>
    <button class="t-btn" id="rightBtn">▶</button>
  </div>
  <div class="hint">Move: A/D or Arrows · Jump: W/Space · Click/Tap block to Mine (Air) or Place selected block</div>
<script>
${SHARED_AUDIO_HELPER}
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
const T = 32, COLS = 14, ROWS = 9;
const BLOCKS = {
  0: { name: 'Air', color: null },
  1: { name: 'Grass', color: '#22c55e', top: '#4ade80' },
  2: { name: 'Dirt', color: '#854d0e' },
  3: { name: 'Stone', color: '#64748b' },
  4: { name: 'Wood', color: '#78350f' },
  5: { name: 'Leaves', color: '#15803d' },
  6: { name: 'Coal', color: '#1e293b' },
  7: { name: 'Torch', color: '#facc15' }
};
let world = [], inv = { 1: 4, 2: 6, 3: 4, 4: 4, 7: 2 }, selected = 1, keys = {}, player = {}, tick = 0;
function genWorld() {
  world = Array.from({ length: ROWS }, () => Array(COLS).fill(0));
  for (let x = 0; x < COLS; x++) {
    const h = 5 + (x % 3 === 0 ? -1 : 0);
    for (let y = h; y < ROWS; y++) {
      if (y === h) world[y][x] = 1;
      else if (y < h + 2) world[y][x] = 2;
      else world[y][x] = (Math.random() < 0.18) ? 6 : 3;
    }
    if (x === 3 || x === 10) {
      world[h-1][x] = 4; world[h-2][x] = 4; world[h-3][x] = 5;
      if (x > 0) world[h-3][x-1] = 5;
      if (x < COLS - 1) world[h-3][x+1] = 5;
    }
  }
  player = { x: 2 * T, y: 2 * T, vx: 0, vy: 0, w: 20, h: 28, ground: false };
  inv = { 1: 4, 2: 6, 3: 4, 4: 4, 7: 2 };
  renderHotbar();
}
function renderHotbar() {
  const hb = document.getElementById('hotbar'); hb.innerHTML = '';
  [1,2,3,4,7].forEach(id => {
    const d = document.createElement('button');
    d.className = 'slot' + (selected === id ? ' active' : '');
    d.innerHTML = BLOCKS[id].name + ' (' + (inv[id]||0) + ')';
    d.onclick = () => { selected = id; renderHotbar(); };
    hb.appendChild(d);
  });
}
document.getElementById('craftBtn').onclick = () => {
  if ((inv[4]||0) >= 1) { inv[4]--; inv[7] = (inv[7]||0) + 2; AudioSys.beep(660, 0.08); renderHotbar(); }
};
document.getElementById('restartBtn').onclick = genWorld;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

canvas.addEventListener('pointerdown', e => {
  const rect = canvas.getBoundingClientRect();
  const cx = Math.floor(((e.clientX - rect.left) * (canvas.width / rect.width)) / T);
  const cy = Math.floor(((e.clientY - rect.top) * (canvas.height / rect.height)) / T);
  if (cx < 0 || cx >= COLS || cy < 0 || cy >= ROWS) return;
  const b = world[cy][cx];
  if (b !== 0) {
    const drop = b === 1 ? 2 : b;
    inv[drop] = (inv[drop]||0) + 1;
    world[cy][cx] = 0;
    AudioSys.beep(220, 0.06, 'square', 0.06);
  } else if ((inv[selected]||0) > 0) {
    world[cy][cx] = selected;
    inv[selected]--;
    AudioSys.beep(440, 0.05, 'triangle', 0.06);
  }
  renderHotbar();
});

window.addEventListener('keydown', e => { keys[e.key.toLowerCase()] = true; if (e.key === ' ') e.preventDefault(); });
window.addEventListener('keyup', e => keys[e.key.toLowerCase()] = false);
const bindHold = (id, key) => {
  const el = document.getElementById(id);
  el.onmousedown = el.ontouchstart = (e) => { e.preventDefault(); keys[key] = true; };
  el.onmouseup = el.ontouchend = () => { keys[key] = false; };
};
bindHold('leftBtn', 'a'); bindHold('rightBtn', 'd'); bindHold('jumpBtn', 'w');

function solidAt(px, py, w, h) {
  const x1 = Math.floor(px / T), x2 = Math.floor((px + w) / T);
  const y1 = Math.floor(py / T), y2 = Math.floor((py + h) / T);
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y >= 0 && world[y][x] !== 0 && world[y][x] !== 7) return true;
  }
  return false;
}
function loop() {
  requestAnimationFrame(loop);
  tick++;
  const isNight = Math.floor(tick / 600) % 2 === 1;
  document.getElementById('dayTime').textContent = isNight ? 'Night' : 'Day';
  player.vx = (keys['a'] || keys['arrowleft']) ? -3 : (keys['d'] || keys['arrowright']) ? 3 : 0;
  if ((keys['w'] || keys['arrowup'] || keys[' ']) && player.ground) { player.vy = -7.5; player.ground = false; AudioSys.beep(380, 0.06); }
  player.vy = Math.min(8, player.vy + 0.4);
  if (!solidAt(player.x + player.vx, player.y, player.w, player.h)) player.x += player.vx;
  if (!solidAt(player.x, player.y + player.vy, player.w, player.h)) { player.y += player.vy; player.ground = false; }
  else { if (player.vy > 0) player.ground = true; player.vy = 0; }

  ctx.fillStyle = isNight ? '#0f172a' : '#38bdf8'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
    const id = world[y][x]; if (!id) continue;
    if (id === 7) {
      ctx.fillStyle = '#78350f'; ctx.fillRect(x*T+13, y*T+12, 6, 20);
      ctx.fillStyle = '#fde047'; ctx.beginPath(); ctx.arc(x*T+16, y*T+10, 6, 0, Math.PI*2); ctx.fill();
    } else {
      ctx.fillStyle = BLOCKS[id].color; ctx.fillRect(x*T, y*T, T-1, T-1);
      if (BLOCKS[id].top) { ctx.fillStyle = BLOCKS[id].top; ctx.fillRect(x*T, y*T, T-1, 6); }
    }
  }
  // Draw player
  ctx.fillStyle = '#60a5fa'; ctx.fillRect(player.x, player.y + 10, player.w, player.h - 10);
  ctx.fillStyle = '#fed7aa'; ctx.fillRect(player.x + 2, player.y, player.w - 4, 12);
}
genWorld(); requestAnimationFrame(loop);
</script>
</body></html>`;

  return {
    genre: 'minecraft_survival',
    title: 'BlockCraft 2D Survival',
    controlsSummary: 'WASD / Arrow Keys to Move & Jump · Click/Tap blocks to Mine & Place · Craft Torches in HUD',
    mechanicsSummary: ['Procedural voxel terrain (Grass, Dirt, Stone, Trees, Coal)', 'Resource mining & block placement', 'Inventory hotbar & torch crafting', 'Dynamic Day/Night cycle'],
    htmlCode
  };
}

function buildPlatformerGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>SkyHop Platformer</title>
<style>${SHARED_GAME_STYLES}</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Score: <b id="score" style="color:#4ade80">0</b></span>
      <span>Level: <b id="level" style="color:#60a5fa">1</b></span>
      <span>Jumps: <b style="color:#c084fc">Double</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="pauseBtn">Pause</button>
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">Restart</button>
    </div>
  </div>
  <canvas id="game" width="460" height="300"></canvas>
  <div class="touch-bar">
    <button class="t-btn" id="leftBtn">◀ Left</button>
    <button class="t-btn" id="jumpBtn">▲ Jump</button>
    <button class="t-btn" id="rightBtn">Right ▶</button>
  </div>
  <div class="hint">Controls: A/D or Left/Right to Run · W / Up / Space to Double Jump · Reach the Gold Flag!</div>
<script>
${SHARED_AUDIO_HELPER}
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
let level = 1, score = 0, paused = false, keys = {}, player, platforms = [], coins = [], hazards = [], flag;
function loadLevel(lvl) {
  level = lvl;
  player = { x: 24, y: 210, w: 22, h: 28, vx: 0, vy: 0, jumps: 0, onGround: false };
  platforms = [
    { x: 0, y: 265, w: 140, h: 35 },
    { x: 170, y: 225, w: 90, h: 14 },
    { x: 285, y: 185, w: 90, h: 14, moveX: lvl > 1 ? 35 : 0, base: 285 },
    { x: 160, y: 135, w: 95, h: 14 },
    { x: 320, y: 100, w: 130, h: 16 }
  ];
  coins = [{x:210,y:195},{x:320,y:155},{x:200,y:105},{x:360,y:72}].map(c => ({...c, got:false}));
  hazards = lvl >= 2 ? [{ x: 185, y: 123, w: 18, h: 12 }] : [];
  flag = { x: 420, y: 58, w: 18, h: 42 };
  document.getElementById('level').textContent = level;
  document.getElementById('score').textContent = score;
}
function doJump() {
  if (paused) return;
  if (player.onGround || player.jumps < 2) {
    player.vy = -8.2; player.onGround = false; player.jumps++;
    AudioSys.beep(player.jumps === 1 ? 420 : 580, 0.08, 'sine', 0.07);
  }
}
window.addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'w') { e.preventDefault(); if (!e.repeat) doJump(); }
  if (e.key === 'p' || e.key === 'P') togglePause();
  if (e.key === 'r' || e.key === 'R') { score = 0; loadLevel(1); }
});
window.addEventListener('keyup', e => keys[e.key.toLowerCase()] = false);
const bindHold = (id, key) => {
  const el = document.getElementById(id);
  el.onmousedown = el.ontouchstart = (e) => { e.preventDefault(); keys[key] = true; };
  el.onmouseup = el.ontouchend = () => { keys[key] = false; };
};
bindHold('leftBtn', 'a'); bindHold('rightBtn', 'd');
document.getElementById('jumpBtn').onmousedown = document.getElementById('jumpBtn').ontouchstart = (e) => { e.preventDefault(); doJump(); };
function togglePause() { paused = !paused; document.getElementById('pauseBtn').textContent = paused ? 'Resume' : 'Pause'; }
document.getElementById('pauseBtn').onclick = togglePause;
document.getElementById('restartBtn').onclick = () => { score = 0; loadLevel(1); };
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

let t = 0;
function loop() {
  requestAnimationFrame(loop);
  if (paused) return;
  t += 0.03;
  platforms.forEach(p => { if (p.moveX) p.x = p.base + Math.sin(t) * p.moveX; });
  player.vx = (keys['a'] || keys['arrowleft']) ? -3.6 : (keys['d'] || keys['arrowright']) ? 3.6 : 0;
  player.vy = Math.min(10, player.vy + 0.42);
  player.x = Math.max(0, Math.min(canvas.width - player.w, player.x + player.vx));
  player.y += player.vy;
  player.onGround = false;

  platforms.forEach(p => {
    if (player.vy >= 0 && player.x + player.w > p.x && player.x < p.x + p.w &&
        player.y + player.h >= p.y && player.y + player.h <= p.y + p.h + 10) {
      player.y = p.y - player.h; player.vy = 0; player.onGround = true; player.jumps = 0;
    }
  });
  if (player.y > canvas.height + 20) { AudioSys.beep(160, 0.2, 'sawtooth'); loadLevel(level); }
  hazards.forEach(h => {
    if (player.x < h.x + h.w && player.x + player.w > h.x && player.y < h.y + h.h && player.y + player.h > h.y) {
      AudioSys.beep(160, 0.2, 'sawtooth'); loadLevel(level);
    }
  });
  coins.forEach(c => {
    if (!c.got && Math.hypot(player.x + 11 - c.x, player.y + 14 - c.y) < 18) {
      c.got = true; score += 50; document.getElementById('score').textContent = score;
      AudioSys.beep(880, 0.07);
    }
  });
  if (player.x + player.w > flag.x && player.x < flag.x + flag.w && player.y + player.h > flag.y && player.y < flag.y + flag.h) {
    score += 200; AudioSys.beep(1046, 0.15); loadLevel(level + 1);
  }

  ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  platforms.forEach(p => {
    ctx.fillStyle = '#334155'; ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.fillStyle = '#38bdf8'; ctx.fillRect(p.x, p.y, p.w, 4);
  });
  hazards.forEach(h => {
    ctx.fillStyle = '#ef4444';
    ctx.beginPath(); ctx.moveTo(h.x, h.y + h.h); ctx.lineTo(h.x + h.w/2, h.y); ctx.lineTo(h.x + h.w, h.y + h.h); ctx.fill();
  });
  coins.forEach(c => {
    if (c.got) return;
    ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(c.x, c.y, 7, 0, Math.PI * 2); ctx.fill();
  });
  ctx.fillStyle = '#e2e8f0'; ctx.fillRect(flag.x, flag.y, 3, flag.h);
  ctx.fillStyle = '#4ade80'; ctx.fillRect(flag.x + 3, flag.y, 18, 12);
  ctx.fillStyle = '#a855f7'; ctx.beginPath(); ctx.roundRect(player.x, player.y, player.w, player.h, 5); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.fillRect(player.x + 13, player.y + 6, 4, 4);
}
loadLevel(1); requestAnimationFrame(loop);
</script>
</body></html>`;

  return {
    genre: 'platformer',
    title: 'SkyHop Platformer',
    controlsSummary: 'A/D or Arrows to Run · W / Up / Space for Double Jump · Touch buttons supported',
    mechanicsSummary: ['Gravity & double-jump physics', 'Moving platforms & spike hazards', 'Collectible coins & multi-level progression', 'Pause, restart & sound toggle'],
    htmlCode
  };
}

function buildShooterGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Starlight Defender</title>
<style>${SHARED_GAME_STYLES}</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Score: <b id="score" style="color:#4ade80">0</b></span>
      <span>Wave: <b id="wave" style="color:#60a5fa">1</b></span>
      <span>Shield: <b id="hp" style="color:#c084fc">3</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="pauseBtn">Pause</button>
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">Restart</button>
    </div>
  </div>
  <canvas id="game" width="440" height="330"></canvas>
  <div class="touch-bar">
    <button class="t-btn" id="leftBtn">◀ Left</button>
    <button class="t-btn" id="fireBtn">✦ Fire Pulse</button>
    <button class="t-btn" id="rightBtn">Right ▶</button>
  </div>
  <div class="hint">Controls: Left/Right or A/D to Pilot · Space to Fire Energy Pulse · P to Pause</div>
<script>
${SHARED_AUDIO_HELPER}
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
let state = {}, keys = {};
function reset() {
  state = { shipX: 220, score: 0, wave: 1, hp: 3, bullets: [], drones: [], paused: false, over: false, cooldown: 0 };
  spawnWave(); updateHud();
}
function spawnWave() {
  state.drones = [];
  const count = 4 + state.wave * 2;
  for (let i = 0; i < count; i++) {
    state.drones.push({ x: 40 + (i % 6) * 65, y: 30 + Math.floor(i / 6) * 34, dir: 1, spd: 1 + state.wave * 0.22 });
  }
}
function updateHud() {
  document.getElementById('score').textContent = state.score;
  document.getElementById('wave').textContent = state.wave;
  document.getElementById('hp').textContent = state.hp;
}
function fire() {
  if (state.paused || state.over || state.cooldown > 0) return;
  state.bullets.push({ x: state.shipX, y: 280 });
  state.cooldown = 12;
  AudioSys.beep(720, 0.05, 'triangle', 0.05);
}
window.addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  if (e.key === ' ') { e.preventDefault(); fire(); }
  if (e.key === 'p' || e.key === 'P') togglePause();
  if (e.key === 'r' || e.key === 'R') reset();
});
window.addEventListener('keyup', e => keys[e.key.toLowerCase()] = false);
const bindHold = (id, k) => {
  const el = document.getElementById(id);
  el.onmousedown = el.ontouchstart = (e) => { e.preventDefault(); keys[k] = true; };
  el.onmouseup = el.ontouchend = () => { keys[k] = false; };
};
bindHold('leftBtn', 'a'); bindHold('rightBtn', 'd');
document.getElementById('fireBtn').onclick = fire;
function togglePause() { state.paused = !state.paused; document.getElementById('pauseBtn').textContent = state.paused ? 'Resume' : 'Pause'; }
document.getElementById('pauseBtn').onclick = togglePause;
document.getElementById('restartBtn').onclick = reset;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

function loop() {
  requestAnimationFrame(loop);
  if (state.paused || state.over) return;
  if (state.cooldown > 0) state.cooldown--;
  if (keys['a'] || keys['arrowleft']) state.shipX = Math.max(24, state.shipX - 4.5);
  if (keys['d'] || keys['arrowright']) state.shipX = Math.min(canvas.width - 24, state.shipX + 4.5);
  if (keys[' ']) fire();

  ctx.fillStyle = '#09090b'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Draw starship
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath(); ctx.moveTo(state.shipX, 278); ctx.lineTo(state.shipX - 16, 308); ctx.lineTo(state.shipX + 16, 308); ctx.closePath(); ctx.fill();

  for (let i = state.bullets.length - 1; i >= 0; i--) {
    const b = state.bullets[i]; b.y -= 7;
    ctx.fillStyle = '#a855f7'; ctx.fillRect(b.x - 2, b.y, 4, 12);
    if (b.y < -15) state.bullets.splice(i, 1);
  }
  let drop = false;
  state.drones.forEach(d => { d.x += d.dir * d.spd; if (d.x < 20 || d.x > canvas.width - 20) drop = true; });
  if (drop) state.drones.forEach(d => { d.dir *= -1; d.y += 18; });

  for (let i = state.drones.length - 1; i >= 0; i--) {
    const d = state.drones[i];
    ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.roundRect(d.x - 12, d.y - 10, 24, 18, 5); ctx.fill();
    for (let bi = state.bullets.length - 1; bi >= 0; bi--) {
      if (Math.hypot(state.bullets[bi].x - d.x, state.bullets[bi].y - d.y) < 16) {
        state.bullets.splice(bi, 1); state.drones.splice(i, 1); state.score += 25;
        AudioSys.beep(520, 0.05); updateHud(); break;
      }
    }
    if (d && d.y > 270) {
      state.drones.splice(i, 1); state.hp--; updateHud();
      AudioSys.beep(180, 0.2, 'sawtooth');
      if (state.hp <= 0) {
        state.over = true;
        ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#fff'; ctx.font = 'bold 22px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('SHIELDS DEPLETED! Score: ' + state.score, canvas.width/2, canvas.height/2);
      }
    }
  }
  if (state.drones.length === 0 && !state.over) { state.wave++; spawnWave(); updateHud(); }
}
reset(); requestAnimationFrame(loop);
</script>
</body></html>`;

  return {
    genre: 'shooter',
    title: 'Starlight Defender',
    controlsSummary: 'Left/Right or A/D to Pilot · Space / Fire button to Shoot Energy Pulses · P to Pause',
    mechanicsSummary: ['Wave-based geometric drone formations', 'Shield health & progressive wave speed', 'Energy pulse cooldown & score system', 'Full touch & keyboard support'],
    htmlCode
  };
}

function buildPuzzleGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>2048 Logic Grid Puzzle</title>
<style>${SHARED_GAME_STYLES}
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; background: #18181d; padding: 10px; border-radius: 14px; border: 1px solid #2e2e36; width: 320px; max-width: 100%; }
  .cell { aspect-ratio: 1; border-radius: 10px; background: #27272c; display: flex; align-items: center; justify-content: center; font-size: 20px; font-weight: 800; color: #fff; }
</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Score: <b id="score" style="color:#4ade80">0</b></span>
      <span>Moves: <b id="moves" style="color:#60a5fa">0</b></span>
      <span>Goal: <b style="color:#facc15">2048</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">New Puzzle</button>
    </div>
  </div>
  <div class="grid" id="grid"></div>
  <div class="touch-bar" style="max-width:320px;">
    <button class="t-btn" onclick="step('left')">◀</button>
    <button class="t-btn" onclick="step('up')">▲</button>
    <button class="t-btn" onclick="step('down')">▼</button>
    <button class="t-btn" onclick="step('right')">▶</button>
  </div>
  <div class="hint">Controls: Arrow Keys / WASD or On-Screen Buttons to Merge Matching Tiles</div>
<script>
${SHARED_AUDIO_HELPER}
const COLORS = { 0:'#27272c', 2:'#334155', 4:'#1e40af', 8:'#0369a1', 16:'#0f766e', 32:'#15803d', 64:'#a16207', 128:'#b45309', 256:'#9333ea', 512:'#be185d', 1024:'#dc2626', 2048:'#eab308' };
let board = [], score = 0, moves = 0;
function init() {
  board = Array.from({length:4}, () => Array(4).fill(0));
  score = 0; moves = 0; addTile(); addTile(); render();
}
function addTile() {
  const empty = [];
  for (let r=0;r<4;r++) for (let c=0;c<4;c++) if (!board[r][c]) empty.push([r,c]);
  if (!empty.length) return;
  const [r,c] = empty[Math.floor(Math.random()*empty.length)];
  board[r][c] = Math.random() < 0.85 ? 2 : 4;
}
function slide(row) {
  let arr = row.filter(v => v);
  for (let i=0;i<arr.length-1;i++) {
    if (arr[i] === arr[i+1]) { arr[i] *= 2; score += arr[i]; arr[i+1] = 0; AudioSys.beep(540, 0.05); }
  }
  arr = arr.filter(v => v);
  while (arr.length < 4) arr.push(0);
  return arr;
}
function step(dir) {
  const prev = JSON.stringify(board);
  if (dir === 'left') board = board.map(r => slide(r));
  if (dir === 'right') board = board.map(r => slide([...r].reverse()).reverse());
  if (dir === 'up' || dir === 'down') {
    for (let c=0;c<4;c++) {
      let col = [board[0][c],board[1][c],board[2][c],board[3][c]];
      if (dir === 'down') col.reverse();
      col = slide(col);
      if (dir === 'down') col.reverse();
      for (let r=0;r<4;r++) board[r][c] = col[r];
    }
  }
  if (JSON.stringify(board) !== prev) { moves++; addTile(); render(); }
}
function render() {
  const g = document.getElementById('grid'); g.innerHTML = '';
  for (let r=0;r<4;r++) for (let c=0;c<4;c++) {
    const v = board[r][c], d = document.createElement('div');
    d.className = 'cell'; d.style.background = COLORS[v] || '#f59e0b';
    d.textContent = v || ''; g.appendChild(d);
  }
  document.getElementById('score').textContent = score;
  document.getElementById('moves').textContent = moves;
}
window.addEventListener('keydown', e => {
  if (['ArrowLeft','a','A'].includes(e.key)) step('left');
  if (['ArrowRight','d','D'].includes(e.key)) step('right');
  if (['ArrowUp','w','W'].includes(e.key)) { e.preventDefault(); step('up'); }
  if (['ArrowDown','s','S'].includes(e.key)) { e.preventDefault(); step('down'); }
});
document.getElementById('restartBtn').onclick = init;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };
init();
</script>
</body></html>`;

  return {
    genre: 'puzzle',
    title: '2048 Logic Grid Puzzle',
    controlsSummary: 'Arrow Keys / WASD or On-Screen Directional Buttons to Merge Tiles toward 2048',
    mechanicsSummary: ['4x4 sliding tile merge rules', 'Score & move counter tracking', 'Color-coded tile values & sound cues', 'Responsive touch & keyboard support'],
    htmlCode
  };
}

function buildHorrorGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Hollow Maze: Flashlight Escape</title>
<style>${SHARED_GAME_STYLES}</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Keys: <b id="keysCount" style="color:#facc15">0/3</b></span>
      <span>Battery: <b id="battery" style="color:#38bdf8">100%</b></span>
      <span id="statusTxt" style="color:#f87171">Find 3 Keys</span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">Restart</button>
    </div>
  </div>
  <canvas id="game" width="420" height="300"></canvas>
  <div class="touch-bar">
    <button class="t-btn" id="lBtn">◀</button>
    <button class="t-btn" id="uBtn">▲</button>
    <button class="t-btn" id="dBtn">▼</button>
    <button class="t-btn" id="rBtn">▶</button>
  </div>
  <div class="hint">Controls: WASD / Arrows to Navigate the Dark · Collect 3 Gold Keys & Reach the Green Exit!</div>
<script>
${SHARED_AUDIO_HELPER}
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
let player, shadow, items, exitDoor, keysHeld = {}, state = { keys: 0, battery: 100, over: false, win: false };
const walls = [
  {x:90,y:0,w:18,h:190}, {x:190,y:95,w:18,h:205}, {x:290,y:0,w:18,h:185}, {x:90,y:230,w:80,h:18}
];
function reset() {
  player = { x: 35, y: 35, r: 9 };
  shadow = { x: 380, y: 250, r: 11, spd: 1.05 };
  items = [{x:50,y:265,t:'key',got:false},{x:240,y:45,t:'key',got:false},{x:365,y:150,t:'key',got:false},{x:145,y:190,t:'bat',got:false}];
  exitDoor = { x: 375, y: 35, w: 26, h: 32 };
  state = { keys: 0, battery: 100, over: false, win: false };
  document.getElementById('keysCount').textContent = '0/3';
  document.getElementById('statusTxt').textContent = 'Find 3 Keys';
}
function hitsWall(nx, ny, r) {
  if (nx < r || nx > canvas.width - r || ny < r || ny > canvas.height - r) return true;
  return walls.some(w => nx + r > w.x && nx - r < w.x + w.w && ny + r > w.y && ny - r < w.y + w.h);
}
window.addEventListener('keydown', e => keysHeld[e.key.toLowerCase()] = true);
window.addEventListener('keyup', e => keysHeld[e.key.toLowerCase()] = false);
const bindHold = (id, k) => {
  const el = document.getElementById(id);
  el.onmousedown = el.ontouchstart = (e) => { e.preventDefault(); keysHeld[k] = true; };
  el.onmouseup = el.ontouchend = () => { keysHeld[k] = false; };
};
bindHold('lBtn','a'); bindHold('rBtn','d'); bindHold('uBtn','w'); bindHold('dBtn','s');
document.getElementById('restartBtn').onclick = reset;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

function loop() {
  requestAnimationFrame(loop);
  if (state.over || state.win) return;
  let dx = (keysHeld['d']||keysHeld['arrowright']?2.4:0) - (keysHeld['a']||keysHeld['arrowleft']?2.4:0);
  let dy = (keysHeld['s']||keysHeld['arrowdown']?2.4:0) - (keysHeld['w']||keysHeld['arrowup']?2.4:0);
  if (!hitsWall(player.x + dx, player.y, player.r)) player.x += dx;
  if (!hitsWall(player.x, player.y + dy, player.r)) player.y += dy;

  // Shadow stalks player
  const ang = Math.atan2(player.y - shadow.y, player.x - shadow.x);
  shadow.x += Math.cos(ang) * shadow.spd; shadow.y += Math.sin(ang) * shadow.spd;
  state.battery = Math.max(25, state.battery - 0.03);
  document.getElementById('battery').textContent = Math.floor(state.battery) + '%';

  items.forEach(it => {
    if (!it.got && Math.hypot(player.x - it.x, player.y - it.y) < 18) {
      it.got = true;
      if (it.t === 'key') { state.keys++; document.getElementById('keysCount').textContent = state.keys + '/3'; AudioSys.beep(700, 0.1); }
      else { state.battery = 100; AudioSys.beep(500, 0.1); }
      if (state.keys === 3) document.getElementById('statusTxt').textContent = 'Escape to Exit!';
    }
  });

  if (state.keys === 3 && player.x > exitDoor.x && player.x < exitDoor.x + exitDoor.w && player.y > exitDoor.y && player.y < exitDoor.y + exitDoor.h) {
    state.win = true; AudioSys.beep(900, 0.25);
  }
  if (Math.hypot(player.x - shadow.x, player.y - shadow.y) < player.r + shadow.r) {
    state.over = true; AudioSys.beep(90, 0.4, 'sawtooth', 0.12);
  }

  ctx.fillStyle = '#09090b'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#27272a'; walls.forEach(w => ctx.fillRect(w.x, w.y, w.w, w.h));
  ctx.fillStyle = state.keys === 3 ? '#22c55e' : '#3f3f46'; ctx.fillRect(exitDoor.x, exitDoor.y, exitDoor.w, exitDoor.h);
  items.forEach(it => {
    if (it.got) return;
    ctx.fillStyle = it.t === 'key' ? '#facc15' : '#38bdf8';
    ctx.beginPath(); ctx.arc(it.x, it.y, 6, 0, Math.PI*2); ctx.fill();
  });
  ctx.fillStyle = '#e4e4e7'; ctx.beginPath(); ctx.arc(player.x, player.y, player.r, 0, Math.PI*2); ctx.fill();
  ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(shadow.x, shadow.y, shadow.r, 0, Math.PI*2); ctx.fill();

  // Darkness mask with flashlight visibility radius
  const lightRadius = 50 + (state.battery / 100) * 85;
  const grad = ctx.createRadialGradient(player.x, player.y, 12, player.x, player.y, lightRadius);
  grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(0.7, 'rgba(0,0,0,0.85)'); grad.addColorStop(1, 'rgba(0,0,0,0.98)');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (state.over || state.win) {
    ctx.fillStyle = 'rgba(0,0,0,0.8)'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = state.win ? '#4ade80' : '#ef4444'; ctx.font = 'bold 24px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(state.win ? 'ESCAPED THE DARKNESS!' : 'CAUGHT BY THE SHADOW', canvas.width/2, canvas.height/2);
  }
}
reset(); requestAnimationFrame(loop);
</script>
</body></html>`;

  return {
    genre: 'horror',
    title: 'Hollow Maze: Flashlight Escape',
    controlsSummary: 'WASD / Arrow Keys or Touch D-Pad to Navigate · Collect 3 Keys & Escape before Battery runs low',
    mechanicsSummary: ['Dynamic radial flashlight cone & battery drain', 'Stalking shadow pursuer AI', 'Key collection & exit unlock', 'Atmospheric darkness occlusion'],
    htmlCode
  };
}

function buildSnakeGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Classic Neon Snake</title>
<style>${SHARED_GAME_STYLES}</style>
</head>
<body>
  <div class="hud">
    <div class="hud-stats">
      <span>Score: <b id="score" style="color:#4ade80">0</b></span>
      <span>Best: <b id="best" style="color:#facc15">0</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="pauseBtn">Pause</button>
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">Restart</button>
    </div>
  </div>
  <canvas id="game" width="400" height="320"></canvas>
  <div class="touch-bar">
    <button class="t-btn" onclick="setDir(-20,0)">◀</button>
    <button class="t-btn" onclick="setDir(0,-20)">▲</button>
    <button class="t-btn" onclick="setDir(0,20)">▼</button>
    <button class="t-btn" onclick="setDir(20,0)">▶</button>
  </div>
  <div class="hint">Controls: Arrow Keys / WASD · P to Pause · R to Restart</div>
<script>
${SHARED_AUDIO_HELPER}
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
const G = 20;
let snake, food, dx, dy, score, best = 0, paused = false, count = 0;
function reset() {
  snake = [{x:160,y:160},{x:140,y:160},{x:120,y:160}]; dx = G; dy = 0; score = 0; paused = false;
  food = { x: Math.floor(Math.random()*20)*G, y: Math.floor(Math.random()*16)*G };
  document.getElementById('score').textContent = 0;
}
function setDir(nx, ny) { if ((nx !== 0 && dx === 0) || (ny !== 0 && dy === 0)) { dx = nx; dy = ny; } }
window.addEventListener('keydown', e => {
  if (e.key==='ArrowLeft'||e.key==='a') setDir(-G,0);
  if (e.key==='ArrowRight'||e.key==='d') setDir(G,0);
  if (e.key==='ArrowUp'||e.key==='w') { e.preventDefault(); setDir(0,-G); }
  if (e.key==='ArrowDown'||e.key==='s') { e.preventDefault(); setDir(0,G); }
  if (e.key==='p') togglePause();
  if (e.key==='r') reset();
});
function togglePause() { paused = !paused; document.getElementById('pauseBtn').textContent = paused ? 'Resume' : 'Pause'; }
document.getElementById('pauseBtn').onclick = togglePause;
document.getElementById('restartBtn').onclick = reset;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

function loop() {
  requestAnimationFrame(loop);
  if (paused || ++count < 7) return;
  count = 0;
  const head = { x: (snake[0].x + dx + canvas.width) % canvas.width, y: (snake[0].y + dy + canvas.height) % canvas.height };
  if (snake.some(s => s.x === head.x && s.y === head.y)) { AudioSys.beep(150, 0.2, 'sawtooth'); reset(); return; }
  snake.unshift(head);
  if (head.x === food.x && head.y === food.y) {
    score += 10; if (score > best) best = score;
    document.getElementById('score').textContent = score;
    document.getElementById('best').textContent = best;
    AudioSys.beep(680, 0.06);
    food = { x: Math.floor(Math.random()*20)*G, y: Math.floor(Math.random()*16)*G };
  } else snake.pop();

  ctx.fillStyle = '#09090b'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(food.x+10, food.y+10, 8, 0, Math.PI*2); ctx.fill();
  ctx.fillStyle = '#22c55e'; snake.forEach((s, i) => { ctx.fillStyle = i===0 ? '#4ade80' : '#22c55e'; ctx.fillRect(s.x+1, s.y+1, G-2, G-2); });
}
reset(); requestAnimationFrame(loop);
</script>
</body></html>`;

  return {
    genre: 'snake',
    title: 'Classic Neon Snake',
    controlsSummary: 'Arrow Keys / WASD or Touch D-Pad to Steer · P to Pause',
    mechanicsSummary: ['Classic grid snake movement', 'Food spawning & tail growth', 'Self-collision reset & best score tracking'],
    htmlCode
  };
}

function buildThreeJs3DGame(): GeneratedGameSpec {
  const htmlCode = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Orbital Sky Runner 3D</title>
<style>${SHARED_GAME_STYLES}
  #glWrap { position: relative; width: 100%; max-width: 520px; aspect-ratio: 16/10; border-radius: 12px; overflow: hidden; border: 1px solid #27272c; background: #07070c; }
  #overlay { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; background: rgba(7,7,12,0.82); backdrop-filter: blur(6px); z-index: 5; text-align: center; padding: 16px; }
  #overlay.hidden { display: none; }
</style>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
</head>
<body>
  <div class="hud" style="max-width:520px">
    <div class="hud-stats">
      <span>Score: <b id="score" style="color:#4ade80">0</b></span>
      <span>Speed: <b id="speed" style="color:#38bdf8">1.0x</b></span>
      <span>Best: <b id="best" style="color:#facc15">0</b></span>
    </div>
    <div class="hud-actions">
      <button class="btn" id="pauseBtn">Pause</button>
      <button class="btn" id="muteBtn">Sound On</button>
      <button class="btn btn-primary" id="restartBtn">Restart</button>
    </div>
  </div>
  <div id="glWrap">
    <div id="overlay">
      <h2 style="font-size:18px;font-weight:700" id="ovTitle">Orbital Sky Runner 3D</h2>
      <p style="font-size:12px;color:#a1a1aa;max-width:300px" id="ovDesc">Pilot the glider through glowing rings and dodge barrier cubes across 3 orbital lanes.</p>
      <button class="btn btn-primary" id="startBtn" style="padding:8px 18px;font-size:13px">Launch 3D Run</button>
    </div>
  </div>
  <div class="touch-bar" style="max-width:520px">
    <button class="t-btn" id="leftBtn">◀ Left</button>
    <button class="t-btn" id="jumpBtn">▲ Hop</button>
    <button class="t-btn" id="rightBtn">Right ▶</button>
  </div>
  <div class="hint">Controls: Arrow Left/Right or A/D to Switch Lanes · Space/Up to Hop · P to Pause</div>
<script>
${SHARED_AUDIO_HELPER}
const wrap = document.getElementById('glWrap');
const overlay = document.getElementById('overlay');
const ovTitle = document.getElementById('ovTitle');
const ovDesc = document.getElementById('ovDesc');
let scene, camera, renderer, player, grid, obstacles = [], crystals = [];
let lane = 0, targetX = 0, velY = 0, posY = 0.6, score = 0, best = 0, speed = 0.24, running = false, paused = false, spawnT = 0;
const LANES = [-2.4, 0, 2.4];

function initThree() {
  if (!window.THREE) {
    ovTitle.textContent = 'WebGL 3D Unavailable Offline';
    ovDesc.textContent = 'Three.js library could not load in offline preview.';
    return false;
  }
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x07070c);
  scene.fog = new THREE.FogExp2(0x07070c, 0.032);
  camera = new THREE.PerspectiveCamera(62, wrap.clientWidth / wrap.clientHeight, 0.1, 120);
  camera.position.set(0, 3.3, 7.2);
  camera.lookAt(0, 1.0, -6);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(wrap.clientWidth, wrap.clientHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); paused = true; });
  wrap.appendChild(renderer.domElement);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(4, 9, 6);
  scene.add(keyLight);
  scene.add(new THREE.AmbientLight(0x6366f1, 0.65));

  grid = new THREE.GridHelper(60, 40, 0x38bdf8, 0x1e293b);
  grid.position.z = -15;
  scene.add(grid);

  const shipGeo = new THREE.ConeGeometry(0.55, 1.5, 4);
  shipGeo.rotateX(-Math.PI / 2);
  const shipMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.4, roughness: 0.3, emissive: 0x0ea5e9, emissiveIntensity: 0.35 });
  player = new THREE.Mesh(shipGeo, shipMat);
  player.position.set(0, 0.6, 2.2);
  scene.add(player);
  return true;
}

function clearEntities() {
  obstacles.forEach(o => scene.remove(o));
  crystals.forEach(c => scene.remove(c));
  obstacles = []; crystals = [];
}

function startGame() {
  if (!scene && !initThree()) return;
  clearEntities();
  lane = 0; targetX = 0; posY = 0.6; velY = 0; score = 0; speed = 0.24; spawnT = 0;
  running = true; paused = false;
  document.getElementById('score').textContent = '0';
  document.getElementById('speed').textContent = '1.0x';
  document.getElementById('pauseBtn').textContent = 'Pause';
  overlay.classList.add('hidden');
  AudioSys.beep(520, 0.09);
}

function gameOver() {
  running = false;
  if (score > best) best = score;
  document.getElementById('best').textContent = String(best);
  ovTitle.textContent = 'Run Complete — Score ' + score;
  ovDesc.textContent = 'Press Restart or Launch 3D Run to beat your best (' + best + ').';
  document.getElementById('startBtn').textContent = 'Play Again';
  overlay.classList.remove('hidden');
  AudioSys.beep(160, 0.22, 'sawtooth');
}

function moveLane(dir) {
  if (!running || paused) return;
  lane = Math.max(-1, Math.min(1, lane + dir));
  targetX = LANES[lane + 1];
  AudioSys.beep(360, 0.04);
}
function hop() {
  if (!running || paused) return;
  if (posY <= 0.65) { velY = 0.24; AudioSys.beep(640, 0.06); }
}
function togglePause() {
  if (!running) return;
  paused = !paused;
  document.getElementById('pauseBtn').textContent = paused ? 'Resume' : 'Pause';
}

window.addEventListener('keydown', e => {
  if (e.key==='ArrowLeft'||e.key==='a') moveLane(-1);
  if (e.key==='ArrowRight'||e.key==='d') moveLane(1);
  if (e.key==='ArrowUp'||e.key===' ') { e.preventDefault(); hop(); }
  if (e.key==='p') togglePause();
});
document.getElementById('leftBtn').onclick = () => moveLane(-1);
document.getElementById('rightBtn').onclick = () => moveLane(1);
document.getElementById('jumpBtn').onclick = hop;
document.getElementById('startBtn').onclick = startGame;
document.getElementById('restartBtn').onclick = startGame;
document.getElementById('pauseBtn').onclick = togglePause;
document.getElementById('muteBtn').onclick = (e) => { AudioSys.muted = !AudioSys.muted; e.target.textContent = AudioSys.muted ? 'Muted' : 'Sound On'; };

function spawnWave() {
  const obsLane = Math.floor(Math.random() * 3);
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1.35, 1.35, 1.35),
    new THREE.MeshStandardMaterial({ color: 0xf43f5e, roughness: 0.35, emissive: 0x881337, emissiveIntensity: 0.3 })
  );
  box.position.set(LANES[obsLane], 0.7, -45);
  scene.add(box);
  obstacles.push(box);

  const crysLane = (obsLane + 1 + Math.floor(Math.random() * 2)) % 3;
  const gem = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.45),
    new THREE.MeshStandardMaterial({ color: 0x4ade80, emissive: 0x22c55e, emissiveIntensity: 0.45 })
  );
  gem.position.set(LANES[crysLane], 0.85, -45);
  scene.add(gem);
  crystals.push(gem);
}

function animate() {
  requestAnimationFrame(animate);
  if (!renderer) return;
  if (running && !paused) {
    speed = Math.min(0.55, speed + 0.00018);
    grid.position.z = ((grid.position.z + speed) % 1.5) - 15;
    player.position.x += (targetX - player.position.x) * 0.22;
    player.rotation.z = (player.position.x - targetX) * 0.25;
    velY -= 0.015;
    posY = Math.max(0.6, posY + velY);
    if (posY === 0.6) velY = 0;
    player.position.y = posY;

    if (++spawnT > Math.max(22, Math.round(48 - speed * 45))) {
      spawnT = 0;
      spawnWave();
    }

    for (let i = obstacles.length - 1; i >= 0; i--) {
      const o = obstacles[i];
      o.position.z += speed;
      o.rotation.y += 0.02;
      if (Math.abs(o.position.z - player.position.z) < 0.9 && Math.abs(o.position.x - player.position.x) < 0.9 && player.position.y < 1.35) {
        gameOver();
        break;
      }
      if (o.position.z > 9) {
        scene.remove(o); obstacles.splice(i, 1);
        score += 5;
        document.getElementById('score').textContent = String(score);
        document.getElementById('speed').textContent = (speed / 0.24).toFixed(1) + 'x';
      }
    }

    for (let i = crystals.length - 1; i >= 0; i--) {
      const c = crystals[i];
      c.position.z += speed;
      c.rotation.y += 0.05;
      if (Math.abs(c.position.z - player.position.z) < 0.95 && Math.abs(c.position.x - player.position.x) < 0.95) {
        score += 20;
        document.getElementById('score').textContent = String(score);
        AudioSys.beep(760, 0.07);
        scene.remove(c); crystals.splice(i, 1);
        continue;
      }
      if (c.position.z > 9) { scene.remove(c); crystals.splice(i, 1); }
    }
  }
  renderer.render(scene, camera);
}
if (initThree()) animate();
</script>
</body></html>`;

  return {
    genre: 'threejs_3d',
    title: 'Orbital Sky Runner 3D',
    controlsSummary: 'Arrow Left/Right or A/D to Switch Lanes · Space/Up to Hop · P to Pause',
    mechanicsSummary: ['Real-time Three.js WebGL 3D scene & fog', 'Three-lane obstacle dodging + emerald crystal scoring', 'Touch buttons, sound toggle & progressive speed scaling'],
    htmlCode
  };
}

export function generateGameFromPrompt(prompt: string): GeneratedGameSpec {
  const genre = classifyGameGenre(prompt);
  switch (genre) {
    case 'threejs_3d': return buildThreeJs3DGame();
    case 'racing': return buildRacingGame();
    case 'minecraft_survival': return buildMinecraftSurvivalGame();
    case 'platformer': return buildPlatformerGame();
    case 'shooter': return buildShooterGame();
    case 'puzzle': return buildPuzzleGame();
    case 'horror': return buildHorrorGame();
    case 'snake': return buildSnakeGame();
  }
}
