// Browser-local portfolio shell. No commands are sent to the host OS.
(() => {
  const root = '/home/vlm326/portfolio';
  let cwd = root;
  let draft = '';
  let searching = false;
  let searchQuery = '';
  let searchIndex = -1;
  const shell = $('#terminal');
  const label = shell.querySelector('label');
  const message = (en, ru) => currentLanguage === 'ru' ? ru : en;
  try {
    const saved = JSON.parse(preferences.getItem('vlm326-terminal-history') || '[]');
    history = Array.isArray(saved) ? saved.filter(x => typeof x === 'string').slice(-200) : [];
  } catch { history = []; }
  historyIndex = history.length;

  window.terminalPrompt = () => `VLM326@portfolio:${cwd === root ? '~' : '~' + cwd.slice(root.length)}$`;
  function refreshPrompt() { label.textContent = terminalPrompt(); updateCursor(); }
  function resolve(path = '.') {
    const parts = (path.startsWith('/') ? path : path.startsWith('~') ? root + path.slice(1) : cwd + '/' + path).split('/');
    const result = [];
    for (const part of parts) {
      if (part === '..') result.pop();
      else if (part && part !== '.') result.push(part);
    }
    return '/' + result.join('/');
  }
  function filesystem() {
    const files = new Map([
      [root, null], [root + '/projects', null], [root + '/research', null],
      [root + '/about.txt', t('command.about')], [root + '/skills.txt', t('command.skills')],
      [root + '/contact.txt', t('command.contact')], [root + '/achievements.log', t('command.achievements')],
      [root + '/research/README.md', t('command.research')]
    ]);
    for (const repo of github.repos) {
      files.set(root + '/projects/' + repo.name, null);
      files.set(root + '/projects/' + repo.name + '/README.md', repoInfo(repo));
    }
    return files;
  }
  function repoInfo(repo) {
    return [repo.name, repo.description || message('No description.', 'Нет описания.'),
      `${repo.language || '—'} · ${repo.stargazers_count || 0} ★`, repo.html_url];
  }
  function findRepo(name) { return github.repos.find(repo => repo.name.toLowerCase() === (name || '').toLowerCase()); }
  function children(path, fs) {
    return [...fs.keys()].filter(key => key.startsWith(path + '/') && !key.slice(path.length + 1).includes('/'));
  }
  function tokenize(raw) {
    const tokens = []; let token = ''; let quote = ''; let started = false;
    for (const char of raw) {
      if (quote) { if (char === quote) quote = ''; else token += char; }
      else if (char === '"' || char === "'") { quote = char; started = true; }
      else if (/\s/.test(char)) { if (started) { tokens.push(token); token = ''; started = false; } }
      else { token += char; started = true; }
    }
    if (quote) throw new Error(message('Unclosed quote.', 'Незакрытая кавычка.'));
    if (started) tokens.push(token);
    return tokens;
  }
  const usage = {
    help: '', cd: '[path]', ls: '[path]', pwd: '', cat: '<path>',
    projects: '[--lang rust] [--sort updated|stars]', repo: '<name>', open: '<name>',
    lang: 'ru|en', style: 'tui|crt', effects: 'on|off', goto: 'about|skills|projects|contact|activity|achievements|terminal',
    cv: 'ru|en', hash: '"text"', demo: 'dedup', fractal: '', clear: '', history: ''
  };
  const descriptions = {
    help: ['List commands and shortcuts', 'Команды и сочетания клавиш'],
    cd: ['Change directory', 'Перейти в каталог'], ls: ['List files', 'Список файлов'],
    cat: ['Read a file', 'Прочитать файл'], projects: ['Filter and sort projects', 'Фильтрация и сортировка проектов'],
    repo: ['Show project details', 'Описание проекта'], open: ['Open project on GitHub', 'Открыть проект на GitHub'],
    lang: ['Set language', 'Выбрать язык'], style: ['Set display style', 'Выбрать стиль'],
    effects: ['Toggle effects', 'Переключить эффекты'], goto: ['Jump to section', 'Перейти к разделу'],
    cv: ['Open CV', 'Открыть резюме'], hash: ['Compute SHA-256', 'Вычислить SHA-256'],
    demo: ['Explore deduplication', 'Демонстрация дедупликации'],
    fractal: ['Open the Mandelbrot lab', 'Открыть лабораторию фрактала Мандельброта']
  };
  const names = () => [...new Set([...Object.keys(commands), ...Object.keys(usage)])].sort();
  async function execute(name, args) {
    const arg = args[0]; const fs = filesystem();
    const invalid = () => { throw new Error(`Usage: ${name} ${usage[name] || ''}`); };
    if (name === 'help') return [...names().map(key => `${(key + ' ' + (usage[key] || '')).padEnd(51)} ${descriptions[key] ? message(...descriptions[key]) : (t('command.help').find(line => line.trim().startsWith(key + ' ')) || '').trim().slice(key.length).trim()}`), '',
      message('Tab: complete · ↑/↓: history · Ctrl+R: search · Ctrl+L: clear · Ctrl+U: erase · Esc: close/search cancel', 'Tab: дополнение · ↑/↓: история · Ctrl+R: поиск · Ctrl+L: очистить экран · Ctrl+U: очистить ввод · Esc: закрыть/отменить поиск')];
    if (name === 'clear') { output.replaceChildren(); return []; }
    if (name === 'pwd') return [cwd];
    if (name === 'cd' || name === 'ls' || name === 'cat') {
      if (args.length > 1 || (name === 'cat' && !arg)) return invalid();
      const path = resolve(arg || (name === 'cd' ? '~' : '.'));
      if (!fs.has(path)) throw new Error(message('Path not found: ', 'Путь не найден: ') + (arg || path));
      if (name === 'cat') {
        if (fs.get(path) === null) throw new Error(message('Is a directory: ', 'Это каталог: ') + path);
        return fs.get(path);
      }
      if (fs.get(path) !== null) throw new Error(message('Not a directory: ', 'Это не каталог: ') + path);
      if (name === 'cd') { cwd = path; return []; }
      return children(path, fs).map(key => key.slice(path.length + 1) + (fs.get(key) === null ? '/' : ''));
    }
    if (name === 'projects') {
      let language; let sort = 'stars';
      for (let i = 0; i < args.length; i += 2) {
        if (args[i] === '--lang' && args[i + 1]) language = args[i + 1];
        else if (args[i] === '--sort' && ['updated', 'stars'].includes(args[i + 1])) sort = args[i + 1];
        else return invalid();
      }
      const repos = github.repos.filter(repo => !language || (repo.language || '').toLowerCase() === language.toLowerCase());
      repos.sort((a, b) => sort === 'updated' ? new Date(b.pushed_at || 0) - new Date(a.pushed_at || 0) : (b.stargazers_count || 0) - (a.stargazers_count || 0));
      return repos.length ? repos.map(repo => `${repo.name} :: ${repo.language || '—'} :: ${repo.stargazers_count || 0} ★`) : t('command.projectsEmpty');
    }
    if (name === 'repo' || name === 'open') {
      if (args.length !== 1) return invalid();
      const repo = findRepo(arg);
      if (!repo) throw new Error(t('command.repoMissing', { name: arg }));
      if (name === 'open') window.open(repo.html_url, '_blank', 'noopener');
      return repoInfo(repo);
    }
    if (['lang', 'style', 'effects', 'cv', 'goto'].includes(name)) {
      if (args.length !== 1) return invalid();
      if (name === 'lang' || name === 'cv') {
        if (!['ru', 'en'].includes(arg)) return invalid();
        if (name === 'lang') applyLanguage(arg);
        else window.open(arg === 'ru' ? 'Moroz_CV.pdf' : 'resume.pdf', '_blank', 'noopener');
      } else if (name === 'style') {
        if (!['tui', 'crt'].includes(arg)) return invalid();
        if (document.documentElement.classList.contains('style-tui') !== (arg === 'tui')) $('#styleToggle').click();
      } else if (name === 'effects') {
        if (!['on', 'off'].includes(arg)) return invalid();
        if (document.documentElement.classList.contains('effects-off') !== (arg === 'off')) $('#effectsToggle').click();
      } else {
        if (!usage.goto.split('|').includes(arg)) return invalid();
        setExpanded(false, true); document.getElementById(arg).scrollIntoView({ behavior: 'instant' });
      }
      return [message('Done: ', 'Готово: ') + name + ' ' + arg];
    }
    if (name === 'hash') {
      if (!args.length) return invalid();
      if (!globalThis.crypto?.subtle) throw new Error(message('SHA-256 requires HTTPS or localhost.', 'SHA-256 требует HTTPS или localhost.'));
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(args.join(' ')));
      return ['SHA-256', [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')];
    }
    if (name === 'fractal') {
      if (args.length) return invalid();
      window.location.href = 'fractal.html';
      return [message('Opening the Mandelbrot lab…', 'Открываю лабораторию фрактала Мандельброта…')];
    }
    if (name === 'demo') {
      if (arg !== 'dedup' || args.length !== 1) return invalid();
      const blocks = ['RUST', 'DATA', 'RUST', 'HASH', 'DATA', 'RUST'];
      const unique = [...new Set(blocks)];
      return [message('Fixed-size blocks (4 bytes):', 'Блоки фиксированного размера (4 байта):'), blocks.join(' | '),
        message('Store unique blocks: ', 'Храним уникальные блоки: ') + unique.join(' | '),
        message('Reconstruction references: ', 'Ссылки для восстановления: ') + blocks.map(block => unique.indexOf(block)).join(' → '),
        `${blocks.length * 4} → ${unique.length * 4} bytes (50%)`,
        message('Payload only; index overhead excluded. Equal blocks share storage.', 'Только данные, без затрат на индекс. Одинаковые блоки хранятся один раз.')];
    }
    if (commands[name] && Object.hasOwn(commands, name)) return commands[name](arg);
    const suggestion = names().find(candidate => candidate.startsWith(name.slice(0, 3))) || names().find(candidate => distance(candidate, name) <= 2);
    return [t('command.unknown', { name }), suggestion ? message('Did you mean ', 'Возможно, вы имели в виду ') + suggestion + '?' : t('command.unknownHint')];
  }
  function distance(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 0; i < a.length; i++) {
      const next = [i + 1];
      for (let j = 0; j < b.length; j++) next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (a[i] !== b[j])));
      row = next;
    }
    return row[b.length];
  }
  let busy = false;
  async function run(raw) {
    if (!raw.trim() || busy) return;
    busy = true;
    history.push(raw.trim()); history = history.slice(-200); historyIndex = history.length;
    preferences.setItem('vlm326-terminal-history', JSON.stringify(history));
    input.value = ''; draft = ''; searching = false;
    print([], raw);
    try {
      const [name, ...args] = tokenize(raw.trim());
      print(await execute(name.toLowerCase(), args));
    } catch (error) { print([error.message]); }
    finally { busy = false; refreshPrompt(); }
  }
  $('#terminalForm').addEventListener('submit', event => { event.preventDefault(); run(input.value); });
  function search() {
    const query = searchQuery.toLowerCase();
    const index = history.findLastIndex((entry, i) => i < searchIndex && entry.toLowerCase().includes(query));
    if (index >= 0) { searchIndex = index; input.value = history[index]; }
    else input.value = searchQuery;
    label.textContent = message('(history search) ', '(поиск истории) ') + searchQuery + ':';
  }
  input.addEventListener('keydown', event => {
    const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
    if (ctrl && ['l', 'u', 'r'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      if (event.key.toLowerCase() === 'l') output.replaceChildren();
      if (event.key.toLowerCase() === 'u') { input.value = ''; searching = false; refreshPrompt(); }
      if (event.key.toLowerCase() === 'r') {
        if (!searching) { draft = input.value; searchQuery = draft; searchIndex = history.length; searching = true; }
        search();
      }
      return;
    }
    if (event.key === 'Escape') { if (searching) { input.value = draft; searching = false; refreshPrompt(); } else setExpanded(false); return; }
    if (searching && event.key === 'Enter') { searching = false; refreshPrompt(); return; }
    if (searching && (event.key.length === 1 || event.key === 'Backspace') && !event.ctrlKey && !event.metaKey) {
      event.preventDefault(); searchQuery = event.key === 'Backspace' ? searchQuery.slice(0, -1) : searchQuery + event.key;
      searchIndex = history.length; search(); return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault(); if (historyIndex === history.length) draft = input.value;
      historyIndex = Math.max(0, Math.min(history.length, historyIndex + (event.key === 'ArrowUp' ? -1 : 1)));
      input.value = historyIndex === history.length ? draft : history[historyIndex];
    }
    if (event.key === 'Tab') { event.preventDefault(); complete(); }
    updateCursor();
  });
  function complete() {
    const value = input.value;
    if (input.selectionStart !== value.length) return;
    const parts = value.split(/\s+/); const prefix = parts.pop(); const command = parts[0];
    let candidates;
    if (!parts.length) candidates = names();
    else if (['repo', 'open'].includes(command)) candidates = github.repos.map(repo => repo.name);
    else if (['cd', 'ls', 'cat'].includes(command)) {
      const slash = prefix.lastIndexOf('/'); const base = slash >= 0 ? prefix.slice(0, slash + 1) : '';
      const fs = filesystem();
      candidates = children(resolve(base || '.'), fs).filter(key => command !== 'cd' || fs.get(key) === null)
        .map(key => base + key.split('/').pop() + (fs.get(key) === null ? '/' : ''));
    } else candidates = { lang: ['ru', 'en'], cv: ['ru', 'en'], style: ['tui', 'crt'], effects: ['on', 'off'], goto: usage.goto.split('|'), demo: ['dedup'], theme: themes, projects: ['--lang', '--sort', 'rust', 'updated', 'stars'] }[command] || [];
    const matches = candidates.filter(candidate => candidate.toLowerCase().startsWith(prefix.toLowerCase()));
    if (matches.length === 1) input.value = value.slice(0, -prefix.length || undefined) + matches[0] + (matches[0].endsWith('/') ? '' : ' ');
    else if (matches.length) print([matches.join('  ')]);
    updateCursor();
  }
  const expand = document.createElement('button'); expand.type = 'button'; expand.className = 'terminal-button';
  expand.setAttribute('aria-expanded', 'false'); expand.setAttribute('aria-controls', 'terminalOutput');
  const form = $('#terminalForm');
  const bar = shell.querySelector('.terminal-window__bar');
  let animationFrame = null;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function updateExpandButton() {
    const value = shell.classList.contains('terminal-expanded');
    expand.setAttribute('aria-expanded', String(value));
    expand.textContent = message(value ? '[ COLLAPSE ]' : '[ EXPAND ]', value ? '[ СВЕРНУТЬ ]' : '[ РАЗВЕРНУТЬ ]');
  }
  function setExpanded(value, immediate = false) {
    if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    animationFrame = null;
    const startHeight = output.getBoundingClientRect().height;
    const startBottom = form.getBoundingClientRect().bottom;
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop || 0;
    const viewportBottom = viewportTop + (viewport?.height || window.innerHeight);
    const anchor = Math.min(startBottom, viewportBottom - 16);
    const menuBottom = $('.menu')?.getBoundingClientRect().bottom || viewportTop;
    const top = Math.max(viewportTop + 16, menuBottom + 16);
    const chromeHeight = shell.getBoundingClientRect().height - startHeight;
    const available = Math.max(0, anchor - top - chromeHeight);
    const endHeight = value ? Math.min(760, available) : 250;
    shell.classList.toggle('terminal-expanded', value);
    updateExpandButton();
    document.documentElement.classList.add('terminal-resizing');
    const duration = immediate || reducedMotion.matches || document.documentElement.classList.contains('effects-off') ? 0 : 300;
    const started = performance.now();
    function frame(now) {
      const progress = duration ? Math.min(1, (now - started) / duration) : 1;
      const eased = 1 - Math.pow(1 - progress, 3);
      output.style.height = `${startHeight + (endHeight - startHeight) * eased}px`;
      // Keep the input anchored while the document grows above it. Avoid
      // browser smooth scrolling and native scroll anchoring competing here.
      const bottom = startBottom + (anchor - startBottom) * eased;
      window.scrollBy({ top: form.getBoundingClientRect().bottom - bottom, behavior: 'instant' });
      updateCursor();
      if (progress < 1) animationFrame = requestAnimationFrame(frame);
      else {
        animationFrame = null;
        document.documentElement.classList.remove('terminal-resizing');
      }
    }
    if (duration) animationFrame = requestAnimationFrame(frame);
    else frame(started);
  }
  expand.addEventListener('click', () => {
    setExpanded(!shell.classList.contains('terminal-expanded'));
    input.focus({ preventScroll: true });
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && shell.classList.contains('terminal-expanded')) {
      setExpanded(false);
      input.focus({ preventScroll: true });
    }
  });
  function fitExpanded() {
    if (shell.classList.contains('terminal-expanded')) setExpanded(true, true);
  }
  window.addEventListener('resize', fitExpanded);
  window.visualViewport?.addEventListener('resize', fitExpanded);
  reducedMotion.addEventListener('change', fitExpanded);
  bar.append(expand);
  shell.addEventListener('click', event => {
    if (event.target.closest('button, a, input') || window.getSelection()?.toString()) return;
    input.focus({ preventScroll: true });
  });
  new MutationObserver(() => { refreshPrompt(); updateExpandButton(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  refreshPrompt(); updateExpandButton();
})();
