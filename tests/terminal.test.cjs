const vm = require('node:vm');
const fs = require('node:fs');
const assert = require('node:assert/strict');
class Element {
  constructor() {
    this.handlers = {}; this.value = ''; this.style = {};
    const classes = new Set();
    this.classList = { add: key => classes.add(key), remove: key => classes.delete(key),
      toggle: (key, value) => value ? classes.add(key) : classes.delete(key), contains: key => classes.has(key) };
  }
  addEventListener(type, fn) { this.handlers[type] = fn; }
  setAttribute() {} append() {} insertBefore() {} focus() {} replaceChildren() {} querySelector() { return new Element(); }
}
const elements = new Map();
const $ = selector => { if (!elements.has(selector)) elements.set(selector, new Element()); return elements.get(selector); };
const printed = [];
const context = { $, input: $('#commandInput'), output: $('#terminalOutput'), history: [], historyIndex: 0,
  preferences: {getItem(){return null;},setItem(){}}, currentLanguage: 'en', updateCursor(){},
  commands: {about:()=>['About'], history:()=>context.history}, themes:['green','amber','white'],
  github:{repos:[{name:'Corrode',language:'Rust',description:'Rust project',html_url:'https://github.com/Vlm326/Corrode',stargazers_count:3}]},
  t:key=>[key], print:lines=>printed.push(...lines), document:{createElement:()=>new Element(),documentElement:new Element(),addEventListener(){}},
  MutationObserver:class{observe(){}}, crypto:require('node:crypto').webcrypto, TextEncoder,
};
context.window = context;
let scrollY = 0;
let time = 0;
let reduced = false;
let pending = new Map();
let frameId = 0;
context.innerHeight = 900;
context.performance = { now: () => time };
context.matchMedia = () => ({ get matches() { return reduced; }, addEventListener() {} });
context.addEventListener = () => {};
context.scrollBy = ({ top }) => { scrollY = Math.max(0, scrollY + top); };
context.requestAnimationFrame = fn => { pending.set(++frameId, fn); return frameId; };
context.cancelAnimationFrame = id => pending.delete(id);
const outputHeight = () => Number.parseFloat(context.output.style.height || '250');
$('#terminal').getBoundingClientRect = () => ({ height: outputHeight() + 80 });
context.output.getBoundingClientRect = () => ({ height: outputHeight() });
$('#terminalForm').getBoundingClientRect = () => ({ bottom: 700 + outputHeight() - 250 - scrollY });
$('.menu').getBoundingClientRect = () => ({ bottom: 100 });
function tick() {
  time += 75;
  const callbacks = [...pending.values()]; pending.clear(); callbacks.forEach(fn => fn(time));
}
function finishAnimation() { for (let i = 0; pending.size && i < 10; i++) tick(); }

vm.createContext(context);
let source = fs.readFileSync(require('node:path').join(__dirname, '../frontend/terminal.js'), 'utf8');
source = source.replace('  refreshPrompt(); updateExpandButton();', '  globalThis.test = {execute, resolve, tokenize, run, complete, setExpanded, updateExpandButton};\n  refreshPrompt(); updateExpandButton();');
vm.runInContext(source, context);
(async()=>{
  const {execute,tokenize,run,complete}=context.test;
  assert.deepEqual(Array.from(tokenize('hash "Hello World"')),['hash','Hello World']);
  assert.throws(()=>tokenize('hash "oops'));
  assert((await execute('ls',[])).includes('projects/'));
  await execute('cd',['projects']);
  assert.equal((await execute('pwd',[]))[0],'/home/vlm326/portfolio/projects');
  assert((await execute('cat',['Corrode/README.md'])).includes('Rust project'));
  await assert.rejects(execute('cd',['Corrode/README.md']));
  await assert.rejects(execute('cat',['Corrode']));
  await execute('cd',['..']);
  await assert.rejects(execute('cd',['../../../../etc']));
  assert.equal((await execute('projects',['--lang','rust'])).length,1);
  assert.equal((await execute('repo',['corrode']))[0],'Corrode');
  await assert.rejects(execute('projects',['--sort','invalid']));
  assert.equal((await execute('hash',['hello']))[1],'2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  assert((await execute('demo',['dedup'])).some(line=>line.includes('24 → 12')));
  assert((await execute('projets',[])).some(line=>line.includes('projects?')));
  context.input.value='cat projects/Cor'; context.input.selectionStart=context.input.value.length; complete();
  assert.equal(context.input.value,'cat projects/Corrode/');
  await run('pwd');
  const key = (key, extra={})=>context.input.handlers.keydown({key,preventDefault(){},...extra});
  context.input.value='unfinished'; key('ArrowUp'); key('ArrowDown'); assert.equal(context.input.value,'unfinished');
  context.input.value='pw'; key('r',{ctrlKey:true}); assert.equal(context.input.value,'pwd'); key('Escape'); assert.equal(context.input.value,'pw');
  const {setExpanded, updateExpandButton} = context.test;
  const bottom = () => $('#terminalForm').getBoundingClientRect().bottom;
  setExpanded(true);
  while (pending.size) { tick(); assert.equal(bottom(), 700); }
  assert.equal(outputHeight(), 504);
  assert(!context.document.documentElement.classList.contains('terminal-resizing'));
  setExpanded(false); finishAnimation(); assert.equal(outputHeight(), 250); assert.equal(bottom(), 700);
  setExpanded(true); tick();
  const halfway = outputHeight();
  setExpanded(false); finishAnimation(); assert.equal(outputHeight(), 250); assert(halfway > 250); assert.equal(bottom(), 700);
  setExpanded(true); tick();
  const frameCount = pending.size; updateExpandButton(); assert.equal(pending.size, frameCount);
  finishAnimation();
  reduced = true; setExpanded(false); assert.equal(pending.size, 0); assert.equal(outputHeight(), 250); assert.equal(bottom(), 700);
  context.innerHeight = 500; setExpanded(true); assert.equal(bottom(), 484); assert.equal(outputHeight(), 288);
  console.log('PASS: anchored expansion, reversal, collapse, reduced motion, viewport bounds and language refresh');
  console.log('PASS: parsing, filesystem, errors, project filtering, SHA-256, deduplication, suggestions, completion, history and search');
})().catch(error=>{console.error(error);process.exitCode=1;});
