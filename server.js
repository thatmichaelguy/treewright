// Treewright - local read-only server.
// Scans a folder tree (directories only) and serves the viewer UI.
// This server never creates, moves, renames or deletes anything: it only calls fs.stat / fs.readdir.
// File names are never sent to the browser; only counts and the newest modified date per folder.
// It can also open a folder in Windows Explorer and show the Windows "Select Folder" dialog (Browse).

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');

const PORT = Number(process.env.PORT) || 4317;
const HOST = '127.0.0.1'; // only reachable from this computer
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_FOLDERS = 50000;
const MAX_PARALLEL_READS = 24;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const SYSTEM_NAMES = new Set(['system volume information', '$recycle.bin', 'recycler']);

async function scanTree(rootPath, { maxDepth, skipHidden, stopAt = [], dates = true }) {
  const started = Date.now();
  const stats = { folders: 0, errors: 0, depthLimited: false, capped: false, stopped: 0 };
  // Folders the user marked "don't show deeper": list their sub-folders but don't look inside them.
  const stopSet = new Set(stopAt.map((id) => String(id).toLowerCase()));

  // Small semaphore so huge trees / network shares don't open thousands of handles at once.
  let active = 0;
  const waiting = [];
  const acquire = () => new Promise((resolve) => {
    if (active < MAX_PARALLEL_READS) { active++; resolve(); } else waiting.push(resolve);
  });
  const release = () => { const next = waiting.shift(); if (next) next(); else active--; };

  const limited = async (fn) => { await acquire(); try { return await fn(); } finally { release(); } };
  // Only the modified date counts. A copied file gets a new created date but keeps its old modified
  // date, and a copied folder's own dates are reset too, so neither would show how old the content is.
  const activity = (st) => st.mtimeMs || 0;

  const isSkipped = (name) => skipHidden && (/^[.$~]/.test(name) || SYSTEM_NAMES.has(name.toLowerCase()));

  // Dates-only walk used inside "don't show deeper" folders: nothing is returned except the newest
  // modified time, how many files/folders were seen, and whether anything couldn't be read.
  async function datesOnly(absPath) {
    const r = { newest: 0, partial: false, files: 0, folders: 0 };
    async function go(p) {
      let entries;
      try { entries = await limited(() => fsp.readdir(p, { withFileTypes: true })); } catch { r.partial = true; return; }
      const targets = [], subs = [];
      for (const e of entries) {
        if (e.isDirectory()) { if (!isSkipped(e.name)) subs.push(path.join(p, e.name)); }
        else if (!e.isSymbolicLink()) { targets.push(path.join(p, e.name)); r.files++; }
      }
      if (!targets.length && !subs.length) targets.push(p); // empty folder: its own date is all there is
      await Promise.all(targets.map((t) => limited(() => fsp.stat(t))
        .then((st) => { r.newest = Math.max(r.newest, activity(st)); })
        .catch(() => { r.partial = true; })));
      r.folders += subs.length;
      await Promise.all(subs.map(go));
    }
    await go(absPath);
    return r;
  }

  async function walk(absPath, id, name, depth) {
    stats.folders++;
    const node = { id, name, fileCount: 0, children: [] };
    if (stats.folders > MAX_FOLDERS) { stats.capped = true; node.unscanned = true; return node; }

    let entries;
    await acquire();
    try {
      entries = await fsp.readdir(absPath, { withFileTypes: true });
    } catch (err) {
      node.error = err.code || err.message;
      stats.errors++;
      return node;
    } finally {
      release();
    }

    const dirNames = [], fileNames = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!isSkipped(entry.name)) dirNames.push(entry.name);
      } else if (entry.isSymbolicLink()) {
        node.links = (node.links || 0) + 1; // symlinks / junctions are never followed
      } else {
        node.fileCount++; // files are only counted, never listed
        fileNames.push(entry.name);
      }
    }

    if (dates) {
      // Newest modified date of the files directly in this folder. The folder's own date is only used
      // when it is empty, because copying a folder resets it even when everything inside is old.
      let newest = 0, unreadable = 0;
      const targets = fileNames.length || dirNames.length ? fileNames.map((f) => path.join(absPath, f)) : [absPath];
      await Promise.all(targets.map((t) => limited(() => fsp.stat(t))
        .then((st) => { newest = Math.max(newest, activity(st)); })
        .catch(() => { unreadable++; })));
      if (newest) node.mtime = Math.round(newest);
      if (unreadable) node.dateErrors = unreadable;
    }
    dirNames.sort(collator.compare);

    const childId = (n) => (id ? id + '\\' + n : n);
    const stopHere = stopSet.has(id.toLowerCase()) && id !== '';
    if (stopHere) stats.stopped++;
    if (stopHere && dates) {
      // Show each sub-folder (e.g. each job) with the newest date found anywhere inside it,
      // but don't send back anything about what is inside.
      node.children = await Promise.all(dirNames.map(async (n) => {
        stats.folders++;
        const r = await datesOnly(path.join(absPath, n));
        const child = { id: childId(n), name: n, children: [], unscanned: true, datesOnly: true, deepFiles: r.files, deepFolders: r.folders };
        if (r.newest) child.mtime = Math.round(r.newest);
        if (r.partial) child.datePartial = true;
        return child;
      }));
      return node;
    }
    if (depth >= maxDepth || stopHere) {
      // List the sub-folders at the depth limit, but don't look inside them.
      node.children = dirNames.map((n) => {
        stats.folders++;
        return { id: childId(n), name: n, children: [], unscanned: true };
      });
      if (dirNames.length && !stopHere) stats.depthLimited = true;
      return node;
    }

    node.children = await Promise.all(
      dirNames.map((n) => walk(path.join(absPath, n), childId(n), n, depth + 1))
    );
    return node;
  }

  const resolved = path.resolve(rootPath);
  const rootName = path.basename(resolved) || resolved;
  const root = await walk(resolved, '', rootName, 0);
  return { rootPath: resolved, root, dates, stats: { ...stats, ms: Date.now() - started }, scannedAt: new Date().toISOString() };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 5e6) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

// Only accept these actions from the Treewright page itself: other web pages can't send a JSON
// POST to this server without a CORS preflight, which this server never approves.
function isJsonPost(req) {
  return req.method === 'POST' && /^application\/json/i.test(req.headers['content-type'] || '');
}

let pickerOpen = false;
function pickFolder(start) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe',
      ['-NoProfile', '-STA', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'pick-folder.ps1')],
      { env: { ...process.env, FM_PICK_START: start || '', FM_PICK_TITLE: 'Choose the folder to map' }, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split('\n')[0])) : resolve(stdout.trim())));
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // Lets the page know it is running with this server (rather than as the hosted, browser-only version).
  if (url.pathname === '/api/info') return sendJson(res, 200, { app: 'treewright', server: true, platform: process.platform });

  if (url.pathname === '/api/scan') {
    let opts = Object.fromEntries(url.searchParams);
    if (req.method === 'POST') {
      try { opts = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'Bad request body.' }); }
    } else if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });
    const target = String(opts.path || '').trim().replace(/^"(.*)"$/, '$1');
    const maxDepth = Math.min(Math.max(parseInt(opts.maxDepth, 10) || 8, 1), 40);
    const skipHidden = opts.skipHidden !== '0' && opts.skipHidden !== false;
    const dates = opts.dates !== '0' && opts.dates !== false;
    const stopAt = Array.isArray(opts.stopAt) ? opts.stopAt : [];
    if (!target) return sendJson(res, 400, { error: 'Please enter a folder path.' });
    try {
      const st = await fsp.stat(target);
      if (!st.isDirectory()) return sendJson(res, 400, { error: 'That path is a file, not a folder.' });
    } catch (err) {
      return sendJson(res, 400, { error: `Can't open that folder (${err.code || err.message}).` });
    }
    try {
      console.log(`Scanning ${target} (max depth ${maxDepth})...`);
      const result = await scanTree(target, { maxDepth, skipHidden, stopAt, dates });
      console.log(`  ${result.stats.folders} folders in ${result.stats.ms} ms`);
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }

  // Open a folder in Windows Explorer (just opens a window; nothing is changed).
  if (url.pathname === '/api/reveal') {
    if (!isJsonPost(req)) return sendJson(res, 405, { error: 'Method not allowed.' });
    let target;
    try { target = String(JSON.parse(await readBody(req)).path || ''); } catch { return sendJson(res, 400, { error: 'Bad request body.' }); }
    if (!target || !path.isAbsolute(target)) return sendJson(res, 400, { error: 'Not a full folder path.' });
    target = path.resolve(target);
    try {
      if (!(await fsp.stat(target)).isDirectory()) throw new Error();
    } catch {
      return sendJson(res, 404, { error: "That folder doesn't exist (any more, or yet)." });
    }
    // explorer.exe returns exit code 1 even when it worked, so the result is ignored.
    execFile('explorer.exe', [target], { windowsHide: false }, () => {});
    return sendJson(res, 200, { ok: true });
  }

  // Show the Windows "Select Folder" dialog and return the chosen path.
  if (url.pathname === '/api/browse') {
    if (!isJsonPost(req)) return sendJson(res, 405, { error: 'Method not allowed.' });
    if (process.platform !== 'win32') return sendJson(res, 501, { error: 'Browse is only available on Windows.' });
    if (pickerOpen) return sendJson(res, 409, { error: 'The folder dialog is already open — check behind other windows.' });
    let start = '';
    try { start = String(JSON.parse(await readBody(req)).start || ''); } catch {}
    pickerOpen = true;
    try {
      const picked = await pickFolder(start);
      return sendJson(res, 200, { path: picked || null });
    } catch (err) {
      return sendJson(res, 500, { error: `Couldn't show the folder dialog (${err.message}).` });
    } finally {
      pickerOpen = false;
    }
  }

  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed.' });

  // Static files from /public
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Treewright running at http://localhost:${PORT}  (read-only, Ctrl+C to stop)`);
});
