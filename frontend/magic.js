const copy = {
  en: {
    back: '[ ← PORTFOLIO ]',
    title: 'Personal constellation',
    loading: 'Connecting to the terminal…',
    locked: 'Sign in to turn your name into a constellation.',
    setup: 'Yandex sign-in is awaiting configuration.',
    cancelled: 'Sign-in was cancelled. You can try again.',
    failed: 'Could not sign in through Yandex. Please try again.',
    unavailable: 'Sign-in is temporarily unavailable. Please try again.',
    offline: 'Could not reach the terminal. Please try again.',
    login: 'Sign in with Yandex',
    retry: 'Try again',
    replay: '[ Replay ]',
    logout: '[ Sign out ]',
    logoutError: 'Could not sign out. Please try again.',
    signal: 'SIGNAL RECEIVED',
    guest: 'GUEST',
    hint: 'Move your pointer or drag to tilt the constellation.',
    staticHint: 'Your constellation is ready.',
    noCanvas: 'This browser could not draw the constellation.',
    switchLanguage: 'Switch to Russian'
  },
  ru: {
    back: '[ ← ПОРТФОЛИО ]',
    title: 'Личное созвездие',
    loading: 'Связь с терминалом…',
    locked: 'Войди, чтобы превратить своё имя в созвездие.',
    setup: 'Вход через Яндекс пока не настроен.',
    cancelled: 'Вход отменён. Можно попробовать ещё раз.',
    failed: 'Не удалось войти через Яндекс. Попробуй ещё раз.',
    unavailable: 'Вход временно недоступен. Попробуй ещё раз.',
    offline: 'Терминал не ответил. Попробуй ещё раз.',
    login: 'Войти через Яндекс',
    retry: 'Попробовать ещё раз',
    replay: '[ Повторить ]',
    logout: '[ Выйти ]',
    logoutError: 'Не удалось выйти. Попробуй ещё раз.',
    signal: 'СИГНАЛ ПРИНЯТ',
    guest: 'ГОСТЬ',
    hint: 'Подвигай курсором или пальцем, чтобы наклонить созвездие.',
    staticHint: 'Твоё созвездие готово.',
    noCanvas: 'Браузер не смог отрисовать созвездие.',
    switchLanguage: 'Переключить на английский'
  }
};

const byId = (id) => document.getElementById(id);
const canvas = byId('magicCanvas');
const stage = canvas.parentElement;
const context = canvas.getContext('2d');
const status = byId('magicStatus');
const signal = byId('magicSignal');
const hint = byId('magicHint');
const login = byId('magicLogin');
const retry = byId('magicRetry');
const replay = byId('magicReplay');
const logout = byId('magicLogout');
const languageButton = byId('magicLanguage');
const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

let language = 'en';
let effectsOff = false;
try {
  language = localStorage.getItem('vlm326-language') === 'ru' ? 'ru' : 'en';
  effectsOff = localStorage.getItem('vlm326-effects') === 'off';
  document.documentElement.classList.toggle('style-tui', localStorage.getItem('vlm326-style') === 'tui');
} catch {
  // The page can run without browser storage.
}
document.documentElement.classList.toggle('effects-off', effectsOff);

let session = null;
let sessionError = false;
let logoutFailed = false;
const loginError = new URLSearchParams(location.search).get('login');
if (loginError !== null) history.replaceState(null, '', location.pathname);
const loginStatus = ['cancelled', 'failed', 'unavailable'].includes(loginError) ? loginError : 'locked';
const withoutMotion = () => effectsOff || motion.matches;
const localized = (name) => copy[language][name];
const viewerName = () => (session?.viewer?.name || localized('guest')).toLocaleUpperCase(language);

function render() {
  const viewer = session?.viewer;
  document.documentElement.lang = language;
  document.title = `${localized('title')} — VLM326`;
  languageButton.textContent = language === 'ru' ? 'EN' : 'RU';
  languageButton.setAttribute('aria-label', localized('switchLanguage'));
  document.querySelectorAll('[data-magic]').forEach((element) => {
    element.textContent = localized(element.dataset.magic);
  });

  stage.classList.toggle('magic-stage--open', Boolean(viewer));
  byId('magicFooter').hidden = !viewer;
  login.hidden = !session?.configured || Boolean(viewer);
  retry.hidden = !sessionError;
  replay.hidden = withoutMotion() || !context;
  status.textContent = localized(sessionError ? 'offline' : !session ? 'loading' : session.configured ? loginStatus : 'setup');
  if (viewer) {
    const message = `${localized('signal')}, ${viewerName()}`;
    signal.textContent = logoutFailed ? localized('logoutError') : message;
    hint.textContent = localized(!context ? 'noCanvas' : withoutMotion() ? 'staticHint' : 'hint');
    canvas.setAttribute('aria-hidden', 'false');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `${localized('title')} · ${viewerName()}`);
  } else {
    canvas.setAttribute('aria-hidden', 'true');
  }
}

async function loadSession() {
  sessionError = false;
  render();
  try {
    const response = await fetch('/api/magic/session', { cache: 'no-store' });
    if (!response.ok) throw new Error('Session request failed');
    session = await response.json();
  } catch {
    sessionError = true;
  }
  render();
  setScene(session?.viewer?.seed ?? null);
}

languageButton.addEventListener('click', () => {
  language = language === 'ru' ? 'en' : 'ru';
  try { localStorage.setItem('vlm326-language', language); } catch { /* Storage is optional. */ }
  render();
  resetLetterParticles();
  requestDraw();
});

retry.addEventListener('click', loadSession);
replay.addEventListener('click', restart);
logout.addEventListener('click', async () => {
  logout.disabled = true;
  try {
    const response = await fetch('/auth/logout', { method: 'POST' });
    if (!response.ok) throw new Error('Sign-out failed');
    location.replace('/magic');
  } catch {
    logoutFailed = true;
    logout.disabled = false;
    render();
  }
});

// Canvas artwork. Geometry is generated in normalized space so it survives a resize.
const AMBIENT_SEED = 'e4c79d0b32eac463a625ef841bd309d1';
const TYPE_MS = 640;
const HOLD_MS = 1030;
const TOTAL_MS = 2580;
const field = document.createElement('canvas');
const fieldContext = field.getContext('2d');
const letterMask = document.createElement('canvas');
const maskContext = letterMask.getContext('2d', { willReadFrequently: true });

let width = 0;
let height = 0;
let pixelRatio = 1;
let artwork = null;
let letterParticles = [];
let textSize = 24;
let started = 0;
let frame = 0;
let tiltX = 0;
let tiltY = 0;
let targetX = 0;
let targetY = 0;

function randomSequence(seed) {
  let a = parseInt(seed.slice(0, 8), 16) | 0;
  let b = parseInt(seed.slice(8, 16), 16) | 0;
  let c = parseInt(seed.slice(16, 24), 16) | 0;
  let d = parseInt(seed.slice(24, 32), 16) | 0;
  function next() {
    const value = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + value | 0;
    return (value >>> 0) / 4294967296;
  }
  for (let i = 0; i < 12; i += 1) next();
  return next;
}

const between = (from, to, amount) => from + (to - from) * amount;
const clamp = (amount) => Math.min(1, Math.max(0, amount));
const ease = (amount) => amount * amount * (3 - 2 * amount);
const TAU = Math.PI * 2;

function constellation(seed) {
  const random = randomSequence(seed);
  const hue = 145 + Math.round(random() * 155);
  const phase = random() * TAU;
  const count = 15 + Math.floor(random() * 5);
  const nodes = Array.from({ length: count }, (_, index) => {
    const angle = phase + (index + random() * .65) / count * TAU;
    const radius = between(.26, .98, random() ** .65);
    return {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      z: between(-1, 1, random()),
      size: between(1.7, 4.1, random() ** 2),
      hue: hue + between(-27, 38, random())
    };
  });

  // Connect each star to the nearest already connected star, then add a handful of cross-links.
  const distance = (a, b) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y);
  const edges = [];
  const connected = new Set([0]);
  while (connected.size < nodes.length) {
    let bestDistance = Infinity;
    let bestEdge;
    for (const a of connected) {
      for (let b = 0; b < nodes.length; b += 1) {
        if (connected.has(b)) continue;
        const length = distance(a, b);
        if (length < bestDistance) {
          bestDistance = length;
          bestEdge = [a, b];
        }
      }
    }
    edges.push(bestEdge);
    connected.add(bestEdge[1]);
  }
  const extra = [];
  for (let a = 0; a < nodes.length; a += 1) {
    for (let b = a + 1; b < nodes.length; b += 1) {
      const length = distance(a, b);
      if (length > .28 && length < .82 && !edges.some(([i, j]) => (a === i && b === j) || (a === j && b === i))) {
        extra.push({ a, b, order: random() });
      }
    }
  }
  extra.sort((a, b) => a.order - b.order);
  for (const { a, b } of extra.slice(0, 5)) edges.push([a, b]);
  return { seed, hue, nodes, edges };
}

function setScene(seed) {
  artwork = seed ? constellation(seed) : null;
  paintField();
  restart();
}

function restart() {
  started = performance.now();
  tiltX = tiltY = targetX = targetY = 0;
  resetLetterParticles();
  requestDraw();
}

function fitCanvas() {
  if (!context) return;
  const bounds = canvas.getBoundingClientRect();
  width = bounds.width;
  height = bounds.height;
  pixelRatio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  paintField();
  resetLetterParticles();
  requestDraw();
}

function paintField() {
  if (!fieldContext || !width || !height) return;
  field.width = canvas.width;
  field.height = canvas.height;
  const ctx = fieldContext;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.fillStyle = '#050b12';
  ctx.fillRect(0, 0, width, height);

  const random = randomSequence(artwork?.seed ?? AMBIENT_SEED);
  const hue = artwork?.hue ?? 169;
  for (let index = 0; index < 5; index += 1) {
    const x = width * between(.17, .83, random());
    const y = height * between(.20, .80, random());
    const radius = Math.max(width, height) * between(.16, .40, random());
    const tint = hue + index * 13 - 25;
    const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
    glow.addColorStop(0, `hsla(${tint}, 62%, 32%, .44)`);
    glow.addColorStop(.4, `hsla(${tint}, 65%, 21%, .22)`);
    glow.addColorStop(1, `hsla(${tint}, 65%, 16%, 0)`);
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  }

  ctx.strokeStyle = '#90d8ce10';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = (width / 2) % 46; x < width; x += 46) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let y = (height / 2) % 46; y < height; y += 46) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  const radius = Math.min(width, height) * .32;
  ctx.save();
  ctx.translate(width * .5, height * .5);
  ctx.strokeStyle = '#94dacf24';
  for (const scale of [1, 1.24]) {
    ctx.beginPath();
    ctx.arc(0, 0, radius * scale, 0, TAU);
    ctx.stroke();
  }
  ctx.beginPath();
  for (let index = 0; index < 48; index += 1) {
    const angle = index * TAU / 48;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    const end = radius * 1.24;
    const start = end - (index % 4 === 0 ? 8 : 3);
    ctx.moveTo(x * start, y * start);
    ctx.lineTo(x * end, y * end);
  }
  ctx.stroke();
  ctx.restore();

  const count = Math.min(480, Math.round(width * height / 1450));
  for (let index = 0; index < count; index += 1) {
    const x = random() * width;
    const y = random() * height;
    const radius = between(.42, 1.8, random() ** 5);
    ctx.fillStyle = `hsla(${hue + random() * 85}, 70%, 84%, ${between(.15, .81, random())})`;
    dot(ctx, x, y, radius);
  }
}

function nameFont() {
  return `700 ${textSize}px ui-monospace, monospace`;
}

function resetLetterParticles() {
  letterParticles = [];
  if (!artwork || withoutMotion() || !context || !maskContext || !width || !height) return;

  const name = viewerName();
  textSize = Math.min(76, width * .103);
  context.font = nameFont();
  const measured = context.measureText(name).width;
  textSize *= Math.min(1, width * .81 / Math.max(measured, 1));
  const maskWidth = Math.ceil(width);
  const maskHeight = Math.ceil(textSize * 2.4);
  letterMask.width = maskWidth;
  letterMask.height = maskHeight;
  maskContext.font = nameFont();
  maskContext.textAlign = 'center';
  maskContext.textBaseline = 'middle';
  maskContext.fillText(name, maskWidth * .5, maskHeight * .5);
  const data = maskContext.getImageData(0, 0, maskWidth, maskHeight).data;
  const random = randomSequence(artwork.seed);
  const step = Math.max(2, Math.floor(textSize / 16));
  for (let y = 0; y < maskHeight; y += step) {
    for (let x = 0; x < maskWidth; x += step) {
      if (data[(y * maskWidth + x) * 4 + 3] < 130) continue;
      letterParticles.push({
        x: x - maskWidth * .5,
        y: y - maskHeight * .5,
        node: Math.floor(random() * artwork.nodes.length),
        spreadX: between(-1, 1, random()),
        spreadY: between(-1, 1, random()),
        delay: random() * .18,
        size: between(.75, 1.5, random())
      });
    }
  }
}

function project(node) {
  const yaw = tiltX * .27;
  const pitch = tiltY * .25;
  const depth = node.z * .37;
  const x = node.x * Math.cos(yaw) + depth * Math.sin(yaw);
  const z = depth * Math.cos(yaw) - node.x * Math.sin(yaw);
  const y = node.y * Math.cos(pitch) - z * Math.sin(pitch);
  const scale = 1 + .21 * (z * Math.cos(pitch) + node.y * Math.sin(pitch));
  const radius = Math.min(width * .40, height * .39);
  return { x: width * .5 + x * radius * scale, y: height * .5 + y * radius * scale, scale };
}

function dot(ctx, x, y, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

function drawName(elapsed) {
  const name = Array.from(viewerName());
  const visible = Math.ceil(name.length * clamp(elapsed / TYPE_MS));
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = '#a4e5d4';
  context.font = '12px ui-monospace, monospace';
  context.fillText(localized('signal'), width * .5, height * .5 - textSize * .82);
  context.fillStyle = '#e0fff7';
  context.font = nameFont();
  context.shadowBlur = 17;
  context.shadowColor = '#90e9db';
  context.fillText(name.slice(0, visible).join('') + (visible < name.length ? '▌' : ''), width * .5, height * .5);
  context.shadowBlur = 0;
}

function drawParticles(nodes, progress) {
  if (progress === 1) return;
  for (const particle of letterParticles) {
    const amount = ease(clamp((progress - particle.delay) / .77));
    const destination = nodes[particle.node];
    const arc = Math.sin(amount * Math.PI) * Math.min(height, width) * .17;
    const x = between(width * .5 + particle.x, destination.x, amount) + particle.spreadX * arc;
    const y = between(height * .5 + particle.y, destination.y, amount) + particle.spreadY * arc;
    const alpha = (1 - amount ** 2) * .83;
    context.fillStyle = `hsla(${artwork.hue}, 83%, 89%, ${alpha})`;
    dot(context, x, y, particle.size);
  }
}

function drawConstellation(nodes, visibility) {
  const { hue, edges } = artwork;
  context.globalAlpha = visibility;
  context.strokeStyle = `hsla(${hue}, 78%, 70%, .72)`;
  context.lineWidth = 1.15;
  context.shadowColor = `hsl(${hue}, 87%, 72%)`;
  context.shadowBlur = 9;
  context.beginPath();
  for (const [a, b] of edges) {
    context.moveTo(nodes[a].x, nodes[a].y);
    context.lineTo(nodes[b].x, nodes[b].y);
  }
  context.stroke();
  context.shadowBlur = 0;

  nodes.forEach(({ x, y, scale }, index) => {
    const star = artwork.nodes[index];
    const radius = star.size * scale;
    const glow = context.createRadialGradient(x, y, 0, x, y, radius * 6);
    glow.addColorStop(0, `hsla(${star.hue}, 97%, 77%, .88)`);
    glow.addColorStop(.24, `hsla(${star.hue}, 90%, 69%, .38)`);
    glow.addColorStop(1, `hsla(${star.hue}, 85%, 63%, 0)`);
    context.fillStyle = glow;
    dot(context, x, y, radius * 6);
    if (star.size > 2.8) {
      context.strokeStyle = `hsla(${star.hue}, 80%, 89%, .53)`;
      context.lineWidth = .8;
      context.beginPath();
      context.moveTo(x - radius * 3, y);
      context.lineTo(x + radius * 3, y);
      context.moveTo(x, y - radius * 3);
      context.lineTo(x, y + radius * 3);
      context.stroke();
    }
    context.fillStyle = '#effffb';
    dot(context, x, y, radius * .62);
  });
  context.globalAlpha = 1;
}

function requestDraw() {
  if (context && !frame) frame = requestAnimationFrame(draw);
}

function draw(time) {
  frame = 0;
  if (!context || !width || !height) return;
  context.clearRect(0, 0, width, height);
  if (field.width && field.height) context.drawImage(field, 0, 0, width, height);
  if (!artwork) return;
  const still = withoutMotion();
  const elapsed = still ? TOTAL_MS : time - started;
  if (elapsed < HOLD_MS) {
    drawName(elapsed);
  } else {
    tiltX = still ? 0 : between(tiltX, targetX, .13);
    tiltY = still ? 0 : between(tiltY, targetY, .13);
    const nodes = artwork.nodes.map(project);
    const progress = clamp((elapsed - HOLD_MS) / (TOTAL_MS - HOLD_MS));
    drawParticles(nodes, progress);
    drawConstellation(nodes, ease(clamp((progress - .38) / .62)));
  }
  if (elapsed < TOTAL_MS || (!still && Math.hypot(tiltX - targetX, tiltY - targetY) > .003)) requestDraw();
}

canvas.addEventListener('pointermove', (event) => {
  if (!artwork || withoutMotion()) return;
  const bounds = canvas.getBoundingClientRect();
  targetX = clamp((event.clientX - bounds.left) / bounds.width) * 2 - 1;
  targetY = clamp((event.clientY - bounds.top) / bounds.height) * 2 - 1;
  requestDraw();
});

function centerTilt() {
  targetX = targetY = 0;
  requestDraw();
}

canvas.addEventListener('pointerleave', centerTilt);
canvas.addEventListener('pointerup', (event) => {
  if (event.pointerType !== 'mouse') centerTilt();
});
canvas.addEventListener('pointercancel', centerTilt);
motion.addEventListener('change', () => {
  render();
  started = performance.now() - TOTAL_MS;
  centerTilt();
});

window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  session = null;
  setScene(null);
  loadSession();
});

if (context) {
  new ResizeObserver(fitCanvas).observe(canvas);
  fitCanvas();
}
loadSession();
