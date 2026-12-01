// Treewright - browser-only folder scanner.
// Used when the page runs without server.js (for example on GitHub Pages). It produces the same
// result shape as server.js's scanTree(), but reads the folder through the browser:
//  - Edge / Chrome: the File System Access API (showDirectoryPicker), read-only.
//  - Other browsers: an <input webkitdirectory> file list (empty folders can't be seen this way).
// Like the server, it only reads folder names, counts files and reads modified dates. Nothing is
// uploaded anywhere: everything stays in this page.
'use strict';
(function () {
  const MAX_FOLDERS = 50000;
  const MAX_PARALLEL = 24;
  const SYSTEM_NAMES = new Set(['system volume information', '$recycle.bin', 'recycler']);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  const hasDirPicker = typeof window.showDirectoryPicker === 'function';

  function skipper(skipHidden) {
    return (name) => skipHidden && (/^[.$~]/.test(name) || SYSTEM_NAMES.has(name.toLowerCase()));
  }

  // ------------------------------------------------------------------------------------------
  // File System Access API (Edge / Chrome)
  // ------------------------------------------------------------------------------------------
  async function scanHandle(rootHandle, rootPath, { maxDepth, skipHidden, stopAt = [], dates = true }) {
    const started = Date.now();
    const stats = { folders: 0, errors: 0, depthLimited: false, capped: false, stopped: 0 };
    const stopSet = new Set(stopAt.map((id) => String(id).toLowerCase()));
    const isSkipped = skipper(skipHidden);

    let active = 0;
    const waiting = [];
    const acquire = () => new Promise((resolve) => { if (active < MAX_PARALLEL) { active++; resolve(); } else waiting.push(resolve); });
    const release = () => { const next = waiting.shift(); if (next) next(); else active--; };
    const limited = async (fn) => { await acquire(); try { return await fn(); } finally { release(); } };

    async function list(dir) {
      const dirs = [], files = [];
      for await (const entry of dir.values()) (entry.kind === 'directory' ? dirs : files).push(entry);
      return { dirs, files };
    }
    const modified = (fileHandle) => limited(() => fileHandle.getFile()).then((f) => f.lastModified || 0);

    // Inside "don't show deeper" folders: only the newest modified date and counts come back.
    async function datesOnly(dir) {
      const r = { newest: 0, partial: false, files: 0, folders: 0 };
      async function go(d) {
        let e;
        try { e = await limited(() => list(d)); } catch { r.partial = true; return; }
        const subs = e.dirs.filter((x) => !isSkipped(x.name));
        r.files += e.files.length; r.folders += subs.length;
        await Promise.all(e.files.map((f) => modified(f).then((t) => { r.newest = Math.max(r.newest, t); }, () => { r.partial = true; })));
        await Promise.all(subs.map(go));
      }
      await go(dir);
      return r;
    }

    async function walk(dir, id, name, depth) {
      stats.folders++;
      const node = { id, name, fileCount: 0, children: [] };
      if (stats.folders > MAX_FOLDERS) { stats.capped = true; node.unscanned = true; return node; }

      let e;
      try { e = await limited(() => list(dir)); } catch (err) { node.error = err.name || err.message; stats.errors++; return node; }
      const subs = e.dirs.filter((x) => !isSkipped(x.name)).sort((a, b) => collator.compare(a.name, b.name));
      node.fileCount = e.files.length;

      if (dates && e.files.length) {
        let newest = 0, unreadable = 0;
        await Promise.all(e.files.map((f) => modified(f).then((t) => { newest = Math.max(newest, t); }, () => { unreadable++; })));
        if (newest) node.mtime = Math.round(newest);
        if (unreadable) node.dateErrors = unreadable;
      }

      const childId = (n) => (id ? id + '\\' + n : n);
      const stopHere = id !== '' && stopSet.has(id.toLowerCase());
      if (stopHere) stats.stopped++;
      if (stopHere && dates) {
        node.children = await Promise.all(subs.map(async (s) => {
          stats.folders++;
          const r = await datesOnly(s);
          const child = { id: childId(s.name), name: s.name, children: [], unscanned: true, datesOnly: true, deepFiles: r.files, deepFolders: r.folders };
          if (r.newest) child.mtime = Math.round(r.newest);
          if (r.partial) child.datePartial = true;
          return child;
        }));
        return node;
      }
      if (depth >= maxDepth || stopHere) {
        node.children = subs.map((s) => { stats.folders++; return { id: childId(s.name), name: s.name, children: [], unscanned: true }; });
        if (subs.length && !stopHere) stats.depthLimited = true;
        return node;
      }
      node.children = await Promise.all(subs.map((s) => walk(s, childId(s.name), s.name, depth + 1)));
      return node;
    }

    const root = await walk(rootHandle, '', rootHandle.name, 0);
    return { rootPath, root, dates, browser: 'fsa', stats: { ...stats, ms: Date.now() - started }, scannedAt: new Date().toISOString() };
  }

  // ------------------------------------------------------------------------------------------
  // <input webkitdirectory> fallback (Firefox, Safari). The browser hands over every file, so the
  // tree is built from their relative paths. Folders with no files anywhere inside are not visible.
  // ------------------------------------------------------------------------------------------
  function scanFileList(files, rootPath, { maxDepth, skipHidden, stopAt = [], dates = true }) {
    const started = Date.now();
    const stats = { folders: 0, errors: 0, depthLimited: false, capped: false, stopped: 0 };
    const stopSet = new Set(stopAt.map((id) => String(id).toLowerCase()));
    const isSkipped = skipper(skipHidden);
    const first = files[0] && (files[0].webkitRelativePath || '').split('/')[0];
    const full = { name: first || 'Folder', dirs: new Map(), files: 0, newest: 0 };

    for (const f of files) {
      const parts = (f.webkitRelativePath || f.name).split('/').slice(1, -1);
      if (parts.some(isSkipped)) continue;
      let n = full;
      for (const p of parts) {
        if (!n.dirs.has(p)) n.dirs.set(p, { name: p, dirs: new Map(), files: 0, newest: 0 });
        n = n.dirs.get(p);
      }
      n.files++;
      if (dates) n.newest = Math.max(n.newest, f.lastModified || 0);
    }
    const deep = (n) => {
      let newest = n.newest, files = n.files, folders = n.dirs.size;
      for (const c of n.dirs.values()) { const r = deep(c); newest = Math.max(newest, r.newest); files += r.files; folders += r.folders; }
      return { newest, files, folders };
    };
    const sorted = (n) => [...n.dirs.values()].sort((a, b) => collator.compare(a.name, b.name));

    function build(n, id, depth) {
      stats.folders++;
      const node = { id, name: n.name, fileCount: n.files, children: [] };
      if (stats.folders > MAX_FOLDERS) { stats.capped = true; node.unscanned = true; return node; }
      if (dates && n.newest) node.mtime = Math.round(n.newest);
      const childId = (c) => (id ? id + '\\' + c : c);
      const stopHere = id !== '' && stopSet.has(id.toLowerCase());
      if (stopHere) stats.stopped++;
      if (stopHere && dates) {
        node.children = sorted(n).map((c) => {
          stats.folders++;
          const r = deep(c);
          const child = { id: childId(c.name), name: c.name, children: [], unscanned: true, datesOnly: true, deepFiles: r.files, deepFolders: r.folders };
          if (r.newest) child.mtime = Math.round(r.newest);
          return child;
        });
        return node;
      }
      if (depth >= maxDepth || stopHere) {
        node.children = sorted(n).map((c) => { stats.folders++; return { id: childId(c.name), name: c.name, children: [], unscanned: true }; });
        if (n.dirs.size && !stopHere) stats.depthLimited = true;
        return node;
      }
      node.children = sorted(n).map((c) => build(c, childId(c.name), depth + 1));
      return node;
    }
    const root = build(full, '', 0);
    return { rootPath, root, dates, browser: 'filelist', stats: { ...stats, ms: Date.now() - started }, scannedAt: new Date().toISOString() };
  }

  // Ask for a folder. Resolves to { name, handle } or { name, files }, or null if cancelled.
  function pick() {
    if (hasDirPicker) {
      return window.showDirectoryPicker({ id: 'treewright', mode: 'read' })
        .then((handle) => ({ name: handle.name, handle }))
        .catch((err) => { if (err.name === 'AbortError') return null; throw err; });
    }
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file'; input.webkitdirectory = true; input.multiple = true;
      input.onchange = () => {
        const files = [...input.files];
        if (!files.length) return resolve(null);
        resolve({ name: files[0].webkitRelativePath.split('/')[0], files });
      };
      input.oncancel = () => resolve(null);
      input.click();
    });
  }

  async function scan(source, rootPath, opts) {
    if (source.handle) {
      // Permission can lapse (e.g. after the tab was in the background for a long time).
      if (source.handle.queryPermission && (await source.handle.queryPermission({ mode: 'read' })) !== 'granted' &&
          (await source.handle.requestPermission({ mode: 'read' })) !== 'granted') throw new Error('Permission to read the folder was refused.');
      return scanHandle(source.handle, rootPath, opts);
    }
    return scanFileList(source.files, rootPath, opts);
  }

  window.BrowserScan = { pick, scan, hasDirPicker };
})();
