(() => {
  const canvas = document.querySelector('#fractalCanvas');
  const context = canvas.getContext('2d', { alpha: false });
  const status = document.querySelector('#status');
  const coordinates = document.querySelector('#coordinates');
  const languageButton = document.querySelector('#languageToggle');
  const prefs = { get: key => { try { return localStorage.getItem(key); } catch { return null; } } };
  const messages = {
    en: { home: '[ ← PORTFOLIO ]', eyebrow: '[ SERVER-SIDE COMPUTATION / RUST ]', title: 'Mandelbrot set', description: 'Every pixel is calculated by the Rust server. Drag to move, scroll to zoom.', reset: '[ RESET VIEW ]', explore: 'EXPLORE', palette: 'PALETTE', server: 'PIXELS COMPUTED ON SERVER // YOU ARE VIEWING SERVER-GENERATED DATA', connecting: 'CONNECTING TO RUST SERVER…', calculating: 'SERVER CALCULATING: {done}/{total} TILES', ready: 'SERVER RENDER COMPLETE · {pixels} PIXELS · {ms} MS', error: 'SERVER ERROR — CHECK THE API AND TRY AGAIN', overview: 'Overview', seahorse: 'Seahorse valley', elephant: 'Elephant valley', spiral: 'Spiral', spectrum: 'Spectrum', sunset: 'Sunset', ice: 'Ice', canvas: 'Mandelbrot fractal. Drag to move and use the mouse wheel to zoom.' },
    ru: { home: '[ ← НА САЙТ ]', eyebrow: '[ ВЫЧИСЛЕНИЯ НА СЕРВЕРЕ / RUST ]', title: 'Множество Мандельброта', description: 'Каждый пиксель вычисляет Rust-сервер. Перетаскивай изображение для перемещения, прокручивай для приближения.', reset: '[ СБРОСИТЬ ВИД ]', explore: 'ИССЛЕДОВАТЬ', palette: 'ПАЛИТРА', server: 'ПИКСЕЛИ ВЫЧИСЛЕНЫ НА СЕРВЕРЕ // ЭТО РЕЗУЛЬТАТ РАБОТЫ СЕРВЕРА', connecting: 'СОЕДИНЕНИЕ С RUST-СЕРВЕРОМ…', calculating: 'СЕРВЕР СЧИТАЕТ: {done}/{total} ПЛИТОК', ready: 'РАСЧЁТ ЗАВЕРШЁН · {pixels} ПИКСЕЛЕЙ · {ms} МС', error: 'ОШИБКА СЕРВЕРА — ПРОВЕРЬ API И ПОВТОРИ', overview: 'Общий вид', seahorse: 'Долина морского конька', elephant: 'Долина слона', spiral: 'Спираль', spectrum: 'Спектр', sunset: 'Закат', ice: 'Лёд', canvas: 'Фрактал Мандельброта. Перетаскивай для перемещения и используй колесо для приближения.' }
  };
  let language = prefs.get('vlm326-language') === 'ru' ? 'ru' : 'en';
  let centerReal = -0.5, centerImag = 0, viewWidth = 3.2, generation = 0;
  let pointer = null;
  let dragRenderTimer = null;
  const maxIterations = 600;
  const tileSize = 128;
  const presets = {
    overview: [-0.5, 0, 3.2], seahorse: [-0.748, 0.102, 0.035],
    elephant: [0.285, 0.01, 0.045], spiral: [-0.761574, -0.0847596, 0.006]
  };
  const palettes = {
    spectrum: [[0, 5, 18], [0, 100, 255], [30, 240, 220], [255, 230, 40], [255, 48, 120], [15, 5, 28]],
    sunset: [[10, 4, 25], [90, 15, 100], [255, 45, 80], [255, 175, 45], [255, 240, 170]],
    ice: [[1, 8, 24], [0, 60, 170], [0, 210, 230], [190, 255, 250], [240, 255, 255]]
  };
  const t = (key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, v), messages[language][key]);

  function applyLanguage() {
    document.documentElement.lang = language;
    document.querySelector('#homeLink').textContent = t('home');
    document.querySelector('#eyebrow').textContent = t('eyebrow');
    document.querySelector('#title').textContent = t('title');
    document.querySelector('#description').textContent = t('description');
    document.querySelector('#resetButton').textContent = t('reset');
    document.querySelector('#presetLabel').textContent = t('explore');
    document.querySelector('#paletteLabel').textContent = t('palette');
    document.querySelector('#serverNote').textContent = t('server');
    canvas.setAttribute('aria-label', t('canvas'));
    const presetsSelect = document.querySelector('#presetSelect');
    Object.keys(presets).forEach((value, i) => { presetsSelect.options[i].textContent = t(value); });
    const paletteSelect = document.querySelector('#paletteSelect');
    ['spectrum', 'sunset', 'ice'].forEach((value, i) => { paletteSelect.options[i].textContent = t(value); });
    languageButton.textContent = language === 'en' ? 'RU' : 'EN';
    languageButton.setAttribute('aria-label', language === 'en' ? 'Переключить на русский' : 'Switch to English');
    if (status.dataset.state === 'error') status.textContent = t('error');
  }

  function color(iteration, palette, limit) {
    if (iteration >= limit) return [0, 0, 0, 255];
    const fraction = Math.log1p(iteration) / Math.log1p(limit);
    const position = fraction * (palette.length - 1);
    const index = Math.floor(position);
    const blend = position - index;
    const a = palette[index], b = palette[Math.min(index + 1, palette.length - 1)];
    return [0, 1, 2].map(channel => Math.round(a[channel] * (1 - blend) + b[channel] * blend)).concat(255);
  }

  async function render() {
    const currentGeneration = ++generation;
    const width = Math.max(256, Math.min(1024, Math.floor(canvas.clientWidth * Math.min(devicePixelRatio || 1, 1.5))));
    const height = Math.round(width * 2 / 3);
    canvas.width = width; canvas.height = height;
    const image = context.createImageData(width, height);
    const tilesX = Math.ceil(width / tileSize), tilesY = Math.ceil(height / tileSize);
    const jobs = [];
    for (let tileY = 0; tileY < tilesY; tileY++) for (let tileX = 0; tileX < tilesX; tileX++) jobs.push([tileX, tileY]);
    const totalTiles = jobs.length;
    const palette = palettes[document.querySelector('#paletteSelect').value];
    let completed = 0;
    const started = performance.now();
    status.dataset.state = 'loading';
    status.textContent = t('calculating', { done: 0, total: totalTiles });
    let failed = false;
    const worker = async () => {
      while (jobs.length && currentGeneration === generation && !failed) {
        const [tileX, tileY] = jobs.shift();
        try {
          const response = await fetch('/api/fractal/tile', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ center_real: centerReal, center_imag: centerImag, view_width: viewWidth, image_width: width, image_height: height, tile_x: tileX, tile_y: tileY, max_iterations: maxIterations })
          });
          if (!response.ok) throw new Error('tile request failed');
          const tile = await response.json();
          if (currentGeneration !== generation) return;
          let offset = 0;
          for (let row = 0; row < tile.height; row++) for (let col = 0; col < tile.width; col++) {
            const rgba = color(tile.iterations[offset++], palette, tile.max_iterations);
            const destination = ((tile.y + row) * width + tile.x + col) * 4;
            image.data[destination] = rgba[0];
            image.data[destination + 1] = rgba[1];
            image.data[destination + 2] = rgba[2];
            image.data[destination + 3] = 255;
          }
          completed++;
          status.textContent = t('calculating', { done: completed, total: totalTiles });
        } catch {
          failed = true;
          if (currentGeneration === generation) { status.dataset.state = 'error'; status.textContent = t('error'); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
    if (failed || currentGeneration !== generation) return;
    context.putImageData(image, 0, 0);
    status.dataset.state = 'ready';
    status.textContent = t('ready', { pixels: (width * height).toLocaleString(language), ms: Math.round(performance.now() - started) });
    coordinates.textContent = `${centerReal.toFixed(6)}, ${centerImag.toFixed(6)} · ×${(3.2 / viewWidth).toFixed(1)}`;
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = canvas.getBoundingClientRect();
    const px = (clientX - rect.left) / rect.width * canvas.width;
    const py = (clientY - rect.top) / rect.height * canvas.height;
    const scale = viewWidth / canvas.width;
    const anchorReal = centerReal + (px - canvas.width / 2) * scale;
    const anchorImag = centerImag + (py - canvas.height / 2) * scale;
    viewWidth = Math.max(1e-8, Math.min(4, viewWidth * factor));
    const nextScale = viewWidth / canvas.width;
    centerReal = anchorReal - (px - canvas.width / 2) * nextScale;
    centerImag = anchorImag - (py - canvas.height / 2) * nextScale;
    render();
  }

  canvas.addEventListener('wheel', event => { event.preventDefault(); zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 0.78 : 1.28); }, { passive: false });
  canvas.addEventListener('pointerdown', event => { pointer = [event.clientX, event.clientY]; canvas.setPointerCapture(event.pointerId); canvas.classList.add('dragging'); });
  canvas.addEventListener('pointermove', event => {
    if (!pointer) return;
    const rect = canvas.getBoundingClientRect();
    const factor = viewWidth / canvas.width;
    centerReal -= (event.clientX - pointer[0]) * canvas.width / rect.width * factor;
    centerImag -= (event.clientY - pointer[1]) * canvas.height / rect.height * factor;
    pointer = [event.clientX, event.clientY];
    if (!dragRenderTimer) dragRenderTimer = setTimeout(() => { dragRenderTimer = null; render(); }, 120);
  });
  const release = () => {
    pointer = null; canvas.classList.remove('dragging');
    if (dragRenderTimer) { clearTimeout(dragRenderTimer); dragRenderTimer = null; render(); }
  };
  canvas.addEventListener('pointerup', release); canvas.addEventListener('pointercancel', release);
  document.querySelector('#resetButton').addEventListener('click', () => { [centerReal, centerImag, viewWidth] = presets.overview; render(); });
  document.querySelector('#presetSelect').addEventListener('change', event => { [centerReal, centerImag, viewWidth] = presets[event.target.value]; render(); });
  document.querySelector('#paletteSelect').addEventListener('change', render);
  languageButton.addEventListener('click', () => { language = language === 'en' ? 'ru' : 'en'; try { localStorage.setItem('vlm326-language', language); } catch {} applyLanguage(); });
  applyLanguage();
  new ResizeObserver(() => render()).observe(canvas);
  render();
})();
