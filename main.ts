'use strict';
const fs = require('fs');

const IN = process.env.MAKEFUN_INPUT_DIR || '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR || '/output';
try { fs.mkdirSync(OUT, { recursive: true }); } catch {}

const WS_MAX = 32; // chars <= 32 are whitespace

// Trie for path interning: node = {name, col, kids}
let root = { name: '', col: -1, kids: null };
const colIndex = new Map(); // name -> column index
const cols = []; // column names in first-seen order
const COMMAS = ['']; // cached comma runs

function commas(n) {
  let s = COMMAS[n];
  if (s === undefined) { s = ','.repeat(n); COMMAS[n] = s; }
  return s;
}

function intern(parent, key) {
  let kids = parent.kids;
  if (kids === null) { kids = new Map(); parent.kids = kids; }
  let node = kids.get(key);
  if (node === undefined) {
    node = { name: parent.name ? parent.name + '.' + key : key, col: -1, kids: null };
    kids.set(key, node);
  }
  return node;
}

function leaf(node) {
  let c = node.col;
  if (c < 0) {
    const name = node.name;
    c = colIndex.get(name);
    if (c === undefined) { c = cols.length; cols.push(name); colIndex.set(name, c); }
    node.col = c;
  }
  return c;
}

const text = []; // scan state shared with helper functions below

// parse a JSON string starting at s[i] === '"'; returns [value, nextIndex]
function parseString(t, i) {
  const start = i + 1;
  const k = t.indexOf('"', start);
  if (k >= 0) {
    const b = t.indexOf('\\', start);
    // no backslash at or before the closing quote => plain slice, no escapes
    if (b < 0 || b > k) return [t.slice(start, k), k + 1];
  }
  let j = start;
  for (;;) {
    const k2 = t.indexOf('"', j);
    // count backslashes immediately before k2
    let n = 0;
    let p = k2 - 1;
    while (p >= 0 && t.charCodeAt(p) === 92) { n++; p--; }
    if (k2 < 0 || (n & 1) === 0) { j = k2; break; } // unescaped closing quote
    j = k2 + 1;
  }
  return [JSON.parse(t.slice(start - 1, j + 1)), j + 1];
}

function skipWS(t, i) {
  let c = t.charCodeAt(i);
  while (c <= WS_MAX) { i++; c = t.charCodeAt(i); }
  return i;
}

// Capture raw array text starting at s[i] === '['; returns [stringifiedArray, nextIndex]
function captureArray(i) {
  const t = text[0];
  const start = i;
  i++; // past '['
  let depth = 1;
  let ws = false;
  while (true) {
    const c = t.charCodeAt(i);
    if (c === 34) { // '"'
      i++;
      while (true) {
        const d = t.charCodeAt(i);
        if (d === 92) { i += 2; continue; }
        if (d === 34) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === 91 || c === 123) { depth++; i++; continue; } // [ {
    if (c === 93 || c === 125) { depth--; i++; if (depth === 0) break; continue; } // ] }
    if (c <= WS_MAX) { ws = true; i++; continue; }
    i++;
  }
  const end = i; // past closing ']'
  let raw = t.slice(start, end);
  if (ws) raw = stripWS(raw);
  return [raw, end];
}

// strip whitespace outside strings
function stripWS(s) {
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s.charCodeAt(i);
    if (c === 34) { // copy string verbatim
      let j = i + 1;
      while (true) {
        const d = s.charCodeAt(j);
        if (d === 92) { j += 2; continue; }
        if (d === 34) { j++; break; }
        j++;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }
    if (c <= WS_MAX) { i++; continue; }
    // scan to next token boundary of interest
    let j = i;
    while (j < n) {
      const d = s.charCodeAt(j);
      if (d === 34 || d <= WS_MAX) break;
      j++;
    }
    out += s.slice(i, j);
    i = j;
  }
  return out;
}

const RE_QUOTE = /[",\n\r]/;

function escapeCell(s) {
  if (!RE_QUOTE.test(s)) return s;
  return '"' + s.replaceAll('"', '""') + '"';
}

// parse object at t[i] === '{' into row cells
function parseObject(node, cells, i) {
  const t = text[0];
  i = skipWS(t, i) + 1; // past '{'
  i = skipWS(t, i);
  if (t.charCodeAt(i) === 125) return i + 1; // '}'
  while (true) {
    // key string
    i = skipWS(t, i);
    let kv;
    [kv, i] = parseString(t, i);
    i = skipWS(t, i) + 1; // past ':'
    i = skipWS(t, i);
    const child = intern(node, kv);
    const c = t.charCodeAt(i);
    if (c === 123) { // '{'
      i = parseObject(child, cells, i);
    } else if (c === 91) { // '['
      let v;
      [v, i] = captureArray(i);
      cells.push(leaf(child), escapeCell(v));
    } else if (c === 34) { // '"'
      let v;
      [v, i] = parseString(t, i);
      cells.push(leaf(child), escapeCell(v));
    } else {
      // literal: scan token to , } or whitespace
      let j = i;
      while (true) {
        const d = t.charCodeAt(j);
        if (d === 44 || d === 125 || d <= WS_MAX) break;
        j++;
      }
      const tok = t.slice(i, j);
      i = j;
      if (tok !== 'null') cells.push(leaf(child), tok);
      // null and missing -> no cell, but column named
      if (tok === 'null') leaf(child);
    }
    i = skipWS(t, i);
    const d = t.charCodeAt(i);
    i++; // past ',' or '}'
    if (d === 125) return i;
    i = skipWS(t, i);
  }
}

const lines = [];

for (const entry of fs.readdirSync(IN, { withFileTypes: true })) {
  const fname = entry.name;
  if (!fname.endsWith('.in') || !entry.isFile()) continue;
  text[0] = fs.readFileSync(IN + '/' + fname, 'utf8');
  root = { name: '', col: -1, kids: null };
  cols.length = 0;
  colIndex.clear();
  lines.length = 0;
  const t = text[0];
  let i = skipWS(t, 0);
  // top-level array
  i = skipWS(t, i + 1); // past '['
  if (t.charCodeAt(i) === 93) {
    // empty array: header only (single empty line)
  } else {
    let first = true;
    while (true) {
      i = skipWS(t, i);
      if (t.charCodeAt(i) === 93) { i++; break; }
      if (!first) { i++; i = skipWS(t, i); } // past ','
      first = false;
      if (t.charCodeAt(i) === 93) { i++; break; }
      const cells = [];
      i = parseObject(root, cells, i);
      lines.push(cells);
    }
  }
  // header
  const n = cols.length;
  const sorted = cols.slice().sort();
  const newCols = new Array(n);
  for (let k = 0; k < n; k++) newCols[k] = escapeCell(sorted[k]);
  const pos = new Array(n);
  const order = new Array(n);
  for (let k = 0; k < n; k++) order[k] = k;
  order.sort((a, b) => (cols[a] < cols[b] ? -1 : cols[a] > cols[b] ? 1 : 0));
  for (let k = 0; k < n; k++) pos[order[k]] = k;
  const headerLine = newCols.join(',');
  lines.unshift(headerLine);
  // rows
  const dense = n <= 32 ? new Array(n) : null;
  const outLines = [headerLine];
  for (let li = 1; li < lines.length; li++) {
    const cells = lines[li];
    if (n === 0) { outLines.push(''); continue; }
    if (dense) {
      dense.fill('');
      for (let k = 0; k < cells.length; k += 2) dense[pos[cells[k]]] = cells[k + 1];
      outLines.push(dense.join(','));
    } else {
      // remap indices in place and insertion-sort pairs by position
      const m = cells.length;
      for (let k = 0; k < m; k += 2) cells[k] = pos[cells[k]];
      for (let a = 2; a < m; a += 2) {
        const p = cells[a];
        const v = cells[a + 1];
        let b = a - 2;
        while (b >= 0 && cells[b] > p) {
          cells[b + 2] = cells[b];
          cells[b + 3] = cells[b + 1];
          b -= 2;
        }
        cells[b + 2] = p;
        cells[b + 3] = v;
      }
      let line = '';
      let prev = -1;
      for (let k = 0; k < m; k += 2) {
        const p = cells[k];
        line += commas(prev < 0 ? p : p - prev) + cells[k + 1];
        prev = p;
      }
      line += commas(m === 0 ? n - 1 : n - 1 - prev);
      outLines.push(line);
    }
  }
  fs.writeFileSync(OUT + '/' + fname.slice(0, -3) + '.out', outLines.join('\n') + '\n');
}
