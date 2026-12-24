// A stand-in page and a stand-in database, for tests that run the app's own source in a vm context. No browser, no
// connection. Written for tests/audit-offline-logging.test.cjs and shared by the other tests/audit-*.test.cjs files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const base = path.resolve(__dirname, '..', '..');
const read = file => fs.readFileSync(path.join(base, file), 'utf8').replace(/\r\n/g, '\n');
const plain = value => JSON.parse(JSON.stringify(value));
const settle = () => new Promise(resolve => setImmediate(resolve));

// The source of one top-level function, found by its header and balanced braces.
function extract(source, header) {
  const start = source.indexOf(header);
  assert.ok(start >= 0, 'missing: ' + header);
  for (let i = source.indexOf('{', start + header.length - 1), depth = 0; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced: ' + header);
}

// ---- a stand-in for the page ------------------------------------------------------------------------------------
// Enough of the DOM for the handlers under test: markup is parsed into elements, and elements answer the selectors,
// properties and methods the app's files use. Nothing is laid out or drawn.
const VOID_TAGS = new Set(['input', 'br', 'img', 'hr', 'wbr']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0' };
const decode = text => String(text).replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m, name) => ENTITIES[name]);
const encode = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function parseInto(root, html) {
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=<>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+))?)*)\s*(\/?)>/g;
  let current = root, last = 0, m;
  const text = chunk => { if (chunk) current.nodes.push(decode(chunk)); };
  while ((m = token.exec(html))) {
    text(html.slice(last, m.index)); last = token.lastIndex;
    if (m[1]) {
      for (let n = current; n !== root; n = n.parent) if (n.tagName === m[1].toLowerCase()) { current = n.parent; break; }
    } else if (m[2]) {
      const attrs = {}, attr = /([^\s=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/g;
      for (let a; (a = attr.exec(m[3] || ''));) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      const el = new El(m[2], attrs); el.parent = current; current.nodes.push(el);
      if (!m[5] && !VOID_TAGS.has(el.tagName)) current = el;
    }
  }
  text(html.slice(last));
}

// One simple selector ("button", "#id", ".a.b", "[data-x]", "[data-x=1]", "div:last-child", "input:checked", "input:not([type])") or a
// chain of them, separated by spaces or by " > ".
function compound(source) {
  const want = { tag: null, id: null, classes: [], attrs: [], last: false, checked: false, not: [] };
  const part = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]|(:last-child)|:not\(([^()]+)\)|(:checked)/y;
  let at = 0;
  while (at < source.length) {
    part.lastIndex = at; const m = part.exec(source);
    if (!m) throw new Error('selector not supported by the stand-in page: ' + source);
    if (m[1]) want.tag = m[1].toLowerCase(); else if (m[2]) want.id = m[2]; else if (m[3]) want.classes.push(m[3]); else if (m[6]) want.last = true; else if (m[7]) want.not.push(compound(m[7])); else if (m[8]) want.checked = true; else want.attrs.push([m[4], m[5]]);
    at = part.lastIndex;
  }
  return want;
}
const fits = (el, want) => (!want.tag || el.tagName === want.tag) && (!want.id || el.id === want.id)
  && (!want.last || (el.parent && el.parent.children.at(-1) === el))
  && (!want.checked || !!(el.checked ?? ('checked' in el.attrs)))      // as ticked by hand, or as it was drawn
  && want.classes.every(c => el.classList.contains(c)) && !want.not.some(n => fits(el, n))
  && want.attrs.every(([name, value]) => name in el.attrs && (value === undefined || el.attrs[name] === value));
function matches(el, selector) {
  return selector.split(',').some(chain => {
    const steps = chain.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
    if (!fits(el, compound(steps.pop()))) return false;
    let from = el.parent;
    while (steps.length) {
      const child = steps.at(-1) === '>' && !!steps.pop(), want = compound(steps.pop());
      while (!child && from && !fits(from, want)) from = from.parent;
      if (child && from && !fits(from, want)) return false;
      if (!from) return false;
      from = from.parent;
    }
    return true;
  });
}

// Whoever is watching an element hears that something inside it changed: a moment later, and once for each batch.
function changed(el) { for (let n = el; n; n = n.parent) for (const w of n.watchers || []) w.hear(); }
class MutationObserver {
  constructor(fn) { this.fn = fn; this.due = false; }
  observe(el, options) { this.options = options; (el.watchers ||= []).push(this); }
  hear() { if (this.due) return; this.due = true; Promise.resolve().then(() => { this.due = false; this.fn([]); }); }
}

class El {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toLowerCase(); this.attrs = attrs; this.nodes = []; this.parent = null;
    this.onclick = null; this.style = {}; this.files = []; this.listeners = {};
  }
  get children() { return this.nodes.filter(n => n instanceof El); }
  get firstElementChild() { return this.children[0] || null; }
  get id() { return this.attrs.id || ''; }
  set id(value) { this.attrs.id = String(value); }
  get htmlFor() { return this.attrs.for || ''; }
  set htmlFor(value) { this.attrs.for = String(value); }
  get className() { return this.attrs.class || ''; }
  set className(value) { this.attrs.class = String(value); }
  get classList() {
    const names = () => this.className.split(/\s+/).filter(Boolean), put = list => { this.attrs.class = list.join(' '); };
    return {
      contains: name => names().includes(name),
      add: name => { if (!names().includes(name)) put([...names(), name]); },
      remove: name => put(names().filter(n => n !== name)),
      toggle: (name, on) => { const want = on === undefined ? !names().includes(name) : !!on; put(want ? [...new Set([...names(), name])] : names().filter(n => n !== name)); return want; },
    };
  }
  get dataset() {
    const data = {};
    for (const name of Object.keys(this.attrs)) if (name.startsWith('data-')) data[name.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = this.attrs[name];
    return data;
  }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  get hidden() { return 'hidden' in this.attrs; }
  set hidden(on) { if (on) this.attrs.hidden = ''; else delete this.attrs.hidden; }
  get disabled() { return 'disabled' in this.attrs; }
  set disabled(on) { if (on) this.attrs.disabled = ''; else delete this.attrs.disabled; }
  get selectedOptions() { const all = this.querySelectorAll('option'), picked = all.filter(o => 'selected' in o.attrs); return picked.length ? picked : all.slice(0, 1); }
  get value() {
    if ('typed' in this) return this.typed;
    if (this.tagName === 'textarea') return this.textContent;
    if (this.tagName === 'select') return this.selectedOptions[0] ? (this.selectedOptions[0].attrs.value ?? '') : '';
    return this.attrs.value ?? '';
  }
  set value(text) { this.typed = String(text); }
  get textContent() { return this.nodes.map(n => (n instanceof El ? n.textContent : n)).join(''); }
  set textContent(text) { this.empty(); this.nodes = [String(text)]; changed(this); }
  get outerHTML() {
    const attrs = Object.entries(this.attrs).map(([name, value]) => ` ${name}="${encode(value)}"`).join('');
    return `<${this.tagName}${attrs}>` + (VOID_TAGS.has(this.tagName) ? '' : this.innerHTML + `</${this.tagName}>`);
  }
  get innerHTML() { return this.nodes.map(n => (n instanceof El ? n.outerHTML : encode(n))).join(''); }
  set innerHTML(html) { this.empty(); parseInto(this, String(html)); changed(this); }
  appendChild(el) { El.prototype.remove.call(el); el.parent = this; this.nodes.push(el); changed(this); return el; }
  prepend(el) { El.prototype.remove.call(el); el.parent = this; this.nodes.unshift(el); changed(this); }
  insertAdjacentHTML(where, html) { assert.equal(where, 'beforeend'); parseInto(this, String(html)); changed(this); }
  replaceChildren(...els) { this.empty(); for (const el of els) this.appendChild(el); changed(this); }
  // What was in it is no longer on the page, as code still holding one of them can tell by isConnected.
  empty() { for (const n of this.nodes) if (n instanceof El) n.parent = null; this.nodes = []; }
  remove() { const from = this.parent; if (from) { from.nodes = from.nodes.filter(n => n !== this); this.parent = null; changed(from); } }
  contains(el) { for (let n = el; n; n = n.parent) if (n === this) return true; return false; }
  get isConnected() { let top = this; while (top.parent) top = top.parent; return top.tagName === 'body'; }
  matches(selector) { return matches(this, selector); }
  get nodeType() { return 1; }
  get parentElement() { return this.parent; }
  closest(selector) { for (let n = this; n; n = n.parent) if (matches(n, selector)) return n; return null; }
  querySelectorAll(selector) {
    const found = [];
    const walk = el => { for (const child of el.children) { if (matches(child, selector)) found.push(child); walk(child); } };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  // A listener that asked to hear first (a capturing one) hears of what happens to anything inside.
  addEventListener(type, fn, options) { (this.listeners[(options === true || (options && options.capture) ? 'first ' : '') + type] ||= []).push(fn); }
  removeEventListener() {}
  happens(type, more) {
    const e = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...more };
    for (let n = this; n; n = n.parent) for (const fn of [...(n.listeners['first ' + type] || [])]) fn(e);
    return e;
  }
  // A browser does not deliver a tap on a button that is switched off.
  click() {
    if (this.disabled) return;
    const e = this.happens('click');
    if (this.onclick) this.onclick(e);
    for (const fn of [...(this.listeners.click || [])]) fn(e);
  }
  // A key pressed on it.
  press(key) { const e = this.happens('keydown', { key }); if (this.onkeydown) this.onkeydown(e); }
  // Something typed in a field, which they are still in.
  write(text) { this.value = text; const e = this.happens('input'); if (this.oninput) this.oninput(e); }
  // Something else picked from a list, or typed in a field and the field left.
  change(value) { this.value = value; const e = this.happens('change'); if (this.onchange) this.onchange(e); }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
  get tabIndex() { return 'tabindex' in this.attrs ? Number(this.attrs.tabindex) : this.takesFocus ? 0 : -1; }
  set tabIndex(n) { this.attrs.tabindex = String(n); }
  get takesFocus() { return 'tabindex' in this.attrs || (this.tagName === 'a' ? 'href' in this.attrs : ['button', 'input', 'select', 'textarea', 'summary'].includes(this.tagName)); }
  // The last element to take focus, for the tests that follow it. As in a browser, one that is not on the page cannot,
  // nor one that is switched off, nor a plain heading.
  focus() { if (this.isConnected && this.takesFocus && !this.disabled) El.focused = this; }
  scrollIntoView() {}
  setSelectionRange() {}
}

function fakePage() {
  const body = new El('body');
  const document = {
    body, activeElement: null,
    createElement: tag => new El(tag),
    getElementById: id => body.querySelector('#' + id),
    querySelector: selector => body.querySelector(selector),
    querySelectorAll: selector => body.querySelectorAll(selector),
    contains: el => body.contains(el),
    addEventListener() {}, removeEventListener() {},
  };
  // sheet() as js/sheets.js builds one: a .modal-bg holding a .sheet, put on the body, taken off by bg.remove().
  const sheet = html => { const bg = new El('div', { class: 'modal-bg' }); bg.innerHTML = '<div class="sheet">' + html + '</div>'; body.appendChild(bg); return bg; };
  const open = () => body.children.filter(el => el.classList.contains('modal-bg'));
  return { body, document, sheet, open, top: () => open().pop() || null };
}

// A tap. The handlers read e.target, e.currentTarget and, on a week row's tick, stop the click going further.
async function press(el) {
  assert.ok(el, 'the control is on the page');
  assert.equal(typeof el.onclick, 'function', 'the control is wired');
  return el.onclick({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} });
}

// ---- a browser's history -----------------------------------------------------------------------------------------
// A list of entries and a place in it. pushState drops what was ahead, replaceState rewrites the entry it is on, and
// go() happens a moment later and is reported with popstate. Nothing happens past either end; for the person holding
// the phone, going back past the first entry closes the app, and press() says so by returning false.
function fakeHistory(start = '/#week') {
  const entries = [{ url: new URL(start, 'https://playbookbp.com'), state: null }], listeners = [];
  let at = 0, steps = 0, reloads = 0;
  const here = () => entries[at];
  const entry = (state, url) => ({ url: url == null || url === '' ? here().url : new URL(url, here().url), state: state ? JSON.parse(JSON.stringify(state)) : null });
  const arrive = to => { if (to < 0 || to >= entries.length) return false; at = to; for (const fn of [...listeners]) fn({ state: here().state }); return true; };
  const add = e => { entries.splice(at + 1); entries.push(e); at++; };
  const go = n => { steps++; setImmediate(() => arrive(at + n)); };
  return {
    history: {
      get state() { return here().state; }, get length() { return entries.length; },
      pushState(state, title, url) { add(entry(state, url)); }, replaceState(state, title, url) { entries[at] = entry(state, url); },
      go, back() { go(-1); }, forward() { go(1); },
    },
    location: {
      get hash() { return here().url.hash; }, get search() { return here().url.search; }, get pathname() { return here().url.pathname; },
      get href() { return here().url.href; }, get origin() { return here().url.origin; }, get hostname() { return here().url.hostname; },
      reload() { reloads++; },
    },
    onPopstate: fn => { listeners.push(fn); },
    // A new page on the same entries, which is what a reload makes: the old page's listeners are gone.
    reload() { listeners.length = 0; },
    press: n => arrive(at + n),
    // What a link to #section does, or a reminder tapped in the phone's own app (js/native.js).
    follow(url) { add({ url: new URL(url, here().url), state: null }); return arrive(at); },
    hashes: () => entries.map(e => e.url.hash), hash: () => here().url.hash, at: () => at,
    over: () => entries.map(e => (e.state && e.state.over) || 0),
    steps: () => steps, reloads: () => reloads,               // how often the app itself went back, and how often it reloaded
  };
}

// ---- a database that answers what the test tells it to -----------------------------------------------------------
// Every request is recorded as { table, op, args, filters }. `answer(call)` returns the response, or nothing for
// "that worked". Storage requests are recorded the same way under 'storage:<bucket>'.
function fakeDb(answer) {
  const calls = [];
  const ask = (table, op, args) => {
    const call = { table, op, args, filters: [] };
    const filter = kind => (column, value) => { call.filters.push([kind, column, value]); return query; };
    const query = {
      select(columns) { if (call.op === 'select') call.columns = columns; else call.returning = columns; return query; },
      insert(row) { call.op = 'insert'; call.args = row; return query; },
      upsert(row, options) { call.op = 'upsert'; call.args = row; call.options = options; return query; },
      update(row) { call.op = 'update'; call.args = row; return query; },
      delete() { call.op = 'delete'; return query; },
      eq: filter('eq'), neq: filter('neq'), gt: filter('gt'), lt: filter('lt'), gte: filter('gte'), lte: filter('lte'), is: filter('is'), in: filter('in'),
      order(column, { ascending = true } = {}) { (call.order ||= []).push([column, ascending]); return query; },
      limit(count) { call.limit = count; return query; }, range() { return query; },
      single() { call.one = true; return query; }, maybeSingle() { call.one = true; return query; },
      then(resolve, reject) { calls.push(call); return Promise.resolve(answer(call) || { data: [], error: null, status: 200 }).then(resolve, reject); },
    };
    return query;
  };
  // A function in the database is asked the same way, and recorded as { table: 'rpc:<name>', op: 'rpc', args }.
  const from = table => ask(table, 'select', null), rpc = (name, args) => ask('rpc:' + name, 'rpc', args);
  const storage = { from: bucket => ({
    async upload(filePath, file, options) { const call = { table: 'storage:' + bucket, op: 'upload', path: filePath, file, options }; calls.push(call); return answer(call) || { data: { path: filePath }, error: null }; },
    async remove(paths) { const call = { table: 'storage:' + bucket, op: 'remove', paths }; calls.push(call); return answer(call) || { data: paths.map(name => ({ name })), error: null }; },
  }) };
  return { sb: { from, rpc, storage }, calls, of: (table, op) => calls.filter(c => c.table === table && (!op || c.op === op)) };
}
// What supabase-js returns when the request never reached the server: an error with no code, and no status. The words are
// the app's own (ppFetch, js/core.js), as the library passes them on: the name, a colon and the message.
const noAnswer = () => ({ data: null, error: { message: "No answer: We can't reach Parent Playbook. Check your connection, or try again in a minute.", details: '', hint: '', code: '' }, status: 0 });
// What it returns when the server answered and said no.
const refusal = (code, status, message = 'new row violates row-level security policy') => ({ data: null, error: { message, details: '', hint: '', code }, status });

// A clock the test sets. `new Date()` and Date.now() follow it; a Date built from arguments does not.
function clock(now) {
  const Real = Date;
  return class extends Real {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new Real(now).getTime(); }
  };
}

const H = (strings, ...values) => strings.reduce((out, s, i) => out + s + (values[i] ?? ''), '');
const esc = s => (s ?? '').toString().replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

module.exports = { base, read, plain, settle, extract, El, MutationObserver, fakePage, fakeHistory, press, fakeDb, noAnswer, refusal, clock, H, esc };
