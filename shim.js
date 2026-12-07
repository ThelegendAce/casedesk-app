/* Offline replacement for the claude.ai runtime: the page's database, user and
   downloads calls are served from this browser's own storage. Nothing is sent anywhere.
   Used by the phone web app and by the desktop offline file. */
(function () {
  var KEY = 'casedesk-db-v1';
  var state = null;
  var photosCol = {};
  var subs = {};
  var FORMATS = ['report', 'worksheet', 'forwarding', 'notesheet', 'bsa63'];
  var KNOWN = ['cases', 'reminders', 'activity', 'reports', 'courts', 'scenes', 'rnd', 'photos'];
  // the desktop file carries the Word formats inside it; the public phone app does not
  var BUILT_IN = !!window.CASEDESK_FORMATS_PACK;

  function pidb(mode, fn) {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { resolve(undefined); return; }
      var o;
      try { o = indexedDB.open('casedesk-ws-photos', 1); } catch (e) { resolve(undefined); return; }
      o.onupgradeneeded = function () { if (!o.result.objectStoreNames.contains('p')) o.result.createObjectStore('p'); };
      o.onerror = function () { reject(o.error); };
      o.onsuccess = function () {
        try {
          var tx = o.result.transaction('p', mode); var rq = fn(tx.objectStore('p'));
          tx.oncomplete = function () { resolve(rq && rq.result); o.result.close(); };
          tx.onerror = function () { reject(tx.error); };
        } catch (e) { try { o.result.close(); } catch (e2) {} reject(e); }
      };
    });
  }
  var photosReady = pidb('readonly', function (s) { return s.get('all'); }).then(function (v) {
    if (v && typeof v === 'object') { photosCol = v; return; }
    if (!window.indexedDB) return;
    return new Promise(function (res) {
      var ao;
      try { ao = indexedDB.open('alpha-casedesk-photos', 1); } catch (e) { res(); return; }
      ao.onupgradeneeded = function () { if (!ao.result.objectStoreNames.contains('kv')) ao.result.createObjectStore('kv'); };
      ao.onerror = function () { res(); };
      ao.onsuccess = function () {
        try {
          var rq = ao.result.transaction('kv', 'readonly').objectStore('kv').get('photos');
          rq.onsuccess = function () {
            if (rq.result && typeof rq.result === 'object') {
              photosCol = rq.result;
              pidb('readwrite', function (s) { return s.put(photosCol, 'all'); }).catch(function () {});
            }
            ao.result.close(); res();
          };
          rq.onerror = function () { ao.result.close(); res(); };
        } catch (e) { try { ao.result.close(); } catch (e2) {} res(); }
      };
    });
  }).catch(function () {});

  var storageWritable = true;
  try {
    localStorage.setItem('__cd_probe__', '1');
    localStorage.removeItem('__cd_probe__');
  } catch (e) { storageWritable = false; }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) {}
    if (!raw) { try { raw = localStorage.getItem('cfsl-case-desk-v1'); } catch (e) {} }
    if (raw) { try { state = JSON.parse(raw); } catch (e) { state = null; } }
    if (!state || typeof state !== 'object') {
      state = window.CASEDESK_SEED ? clone(window.CASEDESK_SEED) : { cases: {} };
      persist();
    } else {
      var hasKey = false;
      try { hasKey = !!localStorage.getItem(KEY); } catch (e) {}
      if (!hasKey) persist();
    }
    if (state.photos && typeof state.photos === 'object') {
      photosCol = Object.assign({}, photosCol, state.photos);
      delete state.photos;
      persist();
      pidb('readwrite', function (s) { return s.put(photosCol, 'all'); }).catch(function () {});
    }
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); return true; }
    catch (e) { note('Could not save: storage is full or blocked'); return false; }
  }
  function persistPhotos() {
    return pidb('readwrite', function (s) { return s.put(photosCol, 'all'); }).catch(function () {});
  }
  function note(msg) {
    var t = document.getElementById('toast'); if (!t) return;
    t.textContent = msg; t.hidden = false; clearTimeout(note._t); note._t = setTimeout(function () { t.hidden = true; }, 3200);
  }
  function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }
  function col(name) {
    if (name === 'photos') return photosCol;
    return state[name] || (state[name] = {});
  }
  function snapshot(name, entries) {
    var c = col(name);
    var keys = entries || Object.keys(c);
    return { docs: keys.map(function (id) { var d = clone(c[id]); return { id: id, data: function () { return d; } }; }) };
  }
  function notify(name) {
    (subs[name] || []).forEach(function (cb) { setTimeout(function () { try { cb(snapshot(name)); } catch (e) {} }, 0); });
  }
  function ref(name, id) {
    return {
      id: id,
      set: async function (data) { if (name === 'photos') await photosReady; col(name)[id] = clone(data); if (name === 'photos') await persistPhotos(); else persist(); notify(name); },
      update: async function (patch) { if (name === 'photos') await photosReady; col(name)[id] = Object.assign({}, col(name)[id] || {}, clone(patch)); if (name === 'photos') await persistPhotos(); else persist(); notify(name); },
      delete: async function () { if (name === 'photos') await photosReady; delete col(name)[id]; if (name === 'photos') await persistPhotos(); else persist(); notify(name); },
      get: async function () { if (name === 'photos') await photosReady; var d = clone(col(name)[id]); return { id: id, exists: d !== undefined, data: function () { return d; } }; }
    };
  }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function query(name, filters, orders, lim) {
    return {
      where: function (f, op, v) { return query(name, filters.concat([[f, op, v]]), orders, lim); },
      orderBy: function (f, dir) { return query(name, filters, orders.concat([[f, dir === 'desc' ? -1 : 1]]), lim); },
      limit: function (n) { return query(name, filters, orders, n); },
      onSnapshot: function (cb, onErr) {
        var self = this;
        var fire = function () { self.get().then(function (sn) { try { cb(sn); } catch (e) { console.error(e); } }).catch(function (e) { if (onErr) onErr(e); }); };
        var w = function () { fire(); };
        (subs[name] = subs[name] || []).push(w);
        fire();
        return function () { subs[name] = (subs[name] || []).filter(function (x) { return x !== w; }); };
      },
      get: async function () {
        if (name === 'photos') await photosReady;
        var c = col(name);
        var ids = Object.keys(c).filter(function (id) {
          var d = c[id]; if (!d) return false;
          return filters.every(function (flt) {
            var a = d[flt[0]], op = flt[1], b = flt[2];
            if (op === '==') return a === b;
            if (op === '!=') return a !== b;
            if (op === '>') return a > b;
            if (op === '>=') return a >= b;
            if (op === '<') return a < b;
            if (op === '<=') return a <= b;
            return true;
          });
        });
        orders.forEach(function (ord) {
          var f = ord[0], sgn = ord[1];
          ids.sort(function (ia, ib) {
            var va = c[ia][f], vb = c[ib][f];
            return (va === vb ? 0 : va > vb ? 1 : -1) * sgn;
          });
        });
        if (lim != null) ids = ids.slice(0, lim);
        return snapshot(name, ids);
      }
    };
  }

  var db = {
    doc: function (path) { var i = path.lastIndexOf('/'); return ref(path.slice(0, i), path.slice(i + 1)); },
    collection: function (name) {
      return {
        doc: function (id) { return ref(name, id || newId()); },
        add: async function (data) { var id = newId(); await ref(name, id).set(data); return { id: id }; },
        where: function (f, op, v) { return query(name, [[f, op, v]], [], null); },
        orderBy: function (f, dir) { return query(name, [], [[f, dir === 'desc' ? -1 : 1]], null); },
        limit: function (n) { return query(name, [], [], n); },
        get: function () { return query(name, [], [], null).get(); },
        onSnapshot: function (cb) {
          (subs[name] = subs[name] || []).push(cb);
          (name === 'photos' ? photosReady : Promise.resolve()).then(function () { cb(snapshot(name)); });
          return function () { subs[name] = (subs[name] || []).filter(function (x) { return x !== cb; }); };
        }
      };
    }
  };
  var user = { can: async function () { return true; } };

  /* Hands a file to the person: the share sheet on iPhone (Save to Files, Print, Mail),
     an ordinary download elsewhere. */
  async function deliver(name, blob) {
    var file = null;
    var touch = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    try { file = new File([blob], name, { type: blob.type || 'application/octet-stream' }); } catch (e) {}
    if (touch && file && navigator.share) {
      try {
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: name });
          return;
        }
      } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    if (touch) note('Prepared "' + name + '" — tap Download or Share ↑ → Save to Files');
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }
  var downloads = { save: function (o) { return deliver(o.filename, o.data instanceof Blob ? o.data : new Blob([o.data])); } };

  load();
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}

  window.claude = {
    use: async function (name) {
      if (name === 'db') return db;
      if (name === 'user') return user;
      if (name === 'downloads') return downloads;
      throw new Error('unavailable');
    }
  };

  /* ---------- Word formats kept on this device (phone app) ---------- */
  function idb(mode, fn) {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { resolve(undefined); return; }
      var o;
      try { o = indexedDB.open('casedesk-formats', 1); } catch (e) { resolve(undefined); return; }
      o.onupgradeneeded = function () { if (!o.result.objectStoreNames.contains('f')) o.result.createObjectStore('f'); };
      o.onerror = function () { reject(o.error); };
      o.onsuccess = function () {
        try {
          var tx = o.result.transaction('f', mode); var rq = fn(tx.objectStore('f'));
          tx.oncomplete = function () { resolve(rq && rq.result); o.result.close(); };
          tx.onerror = function () { reject(tx.error); };
        } catch (e) { try { o.result.close(); } catch (e2) {} reject(e); }
      };
    });
  }
  function b64buf(b64) { var s = atob(b64), u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }
  async function storeFormats(map) {   // map: name -> ArrayBuffer
    var n = 0;
    for (var i = 0; i < FORMATS.length; i++) {
      var b = map[FORMATS[i]]; if (!b) continue;
      await idb('readwrite', (function (k, v) { return function (s) { return s.put(v, k); }; })(FORMATS[i], b)); n++;
    }
    return n;
  }
  async function formatsFromZip(file) {
    var zip = await JSZip.loadAsync(await file.arrayBuffer()), map = {};
    for (var i = 0; i < FORMATS.length; i++) { var e = zip.file(FORMATS[i] + '.docx'); if (e) map[FORMATS[i]] = await e.async('arraybuffer'); }
    return map;
  }
  /* Word formats published next to the app: loaded once and kept on this device, like the iPhone file's built-in formats */
  var autoFormats = null;
  function loadPublishedFormats() {
    if (!autoFormats) autoFormats = fetch('CaseDesk_formats_setup.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('none'); return r.json();
    }).then(function (j) {
      var fm = (j && j._formats) || j || {}, map = {};
      FORMATS.forEach(function (k) { if (fm[k]) map[k] = b64buf(fm[k]); });
      return storeFormats(map).catch(function () {}).then(function () { return map; });
    }).catch(function () { autoFormats = null; return {}; });
    return autoFormats;
  }
  if (!BUILT_IN) {
    window.CASEDESK_FORMATS = async function (name) {
      var b = null;
      try { b = await idb('readonly', function (s) { return s.get(name); }); } catch (e) {}
      if (b) return b;
      var map = await loadPublishedFormats();
      return map[name] || null;
    };
    window.CASEDESK_HAS_FORMATS = async function () {
      try { var b = await idb('readonly', function (s) { return s.get('report'); }); if (b) return true; } catch (e) {}
      var map = await loadPublishedFormats();
      return !!map.report;
    };
    if (/^https?:$/.test(location.protocol)) loadPublishedFormats();
  }

  /* A backup or setup file: case data (compatible with CaseDesk and Alpha Dashboard), optionally with Word formats under "_formats" */
  async function importData(raw) {
    var s = JSON.parse(raw);
    if (s && s.data && typeof s.data === 'object' && !Array.isArray(s.data)) s = s.data;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('bad file');
    var fm = s._formats; delete s._formats;
    delete s.app; delete s.at;
    var hasData = Object.keys(s).some(function (k) { return KNOWN.indexOf(k) >= 0; });
    if (!hasData && !fm) throw new Error('bad file');
    var n = 0;
    if (fm && !BUILT_IN) { var map = {}; Object.keys(fm).forEach(function (k) { map[k] = b64buf(fm[k]); }); n = await storeFormats(map); }
    if (hasData) {
      await photosReady;
      photosCol = (s.photos && typeof s.photos === 'object' && !Array.isArray(s.photos)) ? s.photos : {};
      delete s.photos;
      await persistPhotos();
      state = s;
      if (Array.isArray(s.customOfficers) && typeof window.CASEDESK_RESTORE_OFFICERS === 'function') {
        window.CASEDESK_RESTORE_OFFICERS(s.customOfficers);
      }
      if (!persist()) throw new Error('not saved');
      KNOWN.concat(Object.keys(subs)).forEach(notify);
    }
    return { data: hasData, formats: n };
  }

  /* One picker for everything: a backup/setup .json, or the formats .zip */
  var pick = null;
  function openPicker() { if (pick) pick.click(); }
  window.CASEDESK_LOAD_FORMATS = BUILT_IN ? undefined : openPicker;
  window.CASEDESK_SYNC_STATE_OFFICERS = function (list) {
    if (state) { state.customOfficers = list; persist(); }
  };

  document.addEventListener('DOMContentLoaded', function () {
    var host = document.querySelector('.savectl'); if (!host) return;
    pick = document.createElement('input'); pick.type = 'file'; pick.id = 'restorePick'; pick.hidden = true;
    pick.accept = BUILT_IN ? '.json,application/json' : '.json,.zip,application/json,application/zip';
    pick.onchange = async function () {
      var f = pick.files && pick.files[0]; pick.value = ''; if (!f) return;
      try {
        if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
          if (BUILT_IN) throw new Error('bad file');
          var n = await storeFormats(await formatsFromZip(f));
          note(n ? n + ' Word formats loaded. Documents can now be prepared.' : 'That zip has no Case Desk formats');
        } else {
          var r = await importData(await f.text());
          note(r.data && r.formats ? 'Data and ' + r.formats + ' Word formats loaded' : r.formats ? r.formats + ' Word formats loaded' : 'Data restored');
        }
        if (typeof window.CASEDESK_REFRESH === 'function') window.CASEDESK_REFRESH();
      } catch (e) { note('That file is not a Case Desk backup, setup or formats file'); }
    };
    var bk = document.createElement('button'); bk.textContent = 'Backup'; bk.title = 'Save all data to a file';
    bk.onclick = async function () {
      await photosReady;
      var d = new Date(); var day = new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
      var out = Object.assign({ app: 'casedesk', at: new Date().toISOString() }, state);
      if (photosCol && Object.keys(photosCol).length) out.photos = photosCol;
      if (typeof window.CASEDESK_GET_CUSTOM_OFFICERS === 'function') {
        out.customOfficers = window.CASEDESK_GET_CUSTOM_OFFICERS();
      }
      deliver('CaseDesk_backup_' + day + '.json', new Blob([JSON.stringify(out)], { type: 'application/json' }));
    };
    var rs = document.createElement('button'); rs.textContent = 'Restore'; rs.id = 'btnRestore';
    rs.title = BUILT_IN ? 'Replace all data from a backup file' : 'Load a backup or setup file (data and Word formats)';
    rs.onclick = openPicker;
    host.appendChild(bk); host.appendChild(rs); host.appendChild(pick);
  });

  document.addEventListener('DOMContentLoaded', function () {
    if (!storageWritable) {
      var dbB = document.getElementById('dbBanner');
      if (dbB) {
        dbB.innerHTML = '<b>Read-only preview on iPhone:</b> Quick Look restricts local saving. Open in an HTML viewer / Safari with storage enabled, or tap <b>Backup</b> above before closing to export a .json copy.';
        dbB.hidden = false;
      }
    }
    var b = document.getElementById('iosInstallBanner');
    var dis = document.getElementById('iosInstallDismiss');
    if (!b) return;
    if (dis) dis.onclick = function () { b.hidden = true; try { localStorage.setItem('casedesk-ios-tip', '0'); } catch (e) {} };
    var ua = navigator.userAgent || '';
    var isIos = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    var dismissed = false; try { dismissed = localStorage.getItem('casedesk-ios-tip') === '0'; } catch (e) {}
    if (isIos && !standalone && !dismissed) {
      var tit = document.getElementById('iosInstallTitle');
      var desc = document.getElementById('iosInstallDesc');
      if (location.protocol === 'file:' || location.protocol === 'content:') {
        if (tit) tit.textContent = 'iPhone Safari Offline Edition';
        if (desc) desc.innerHTML = 'Runs 100% offline with built-in Word formats &amp; PDF export. Tap <b>Backup</b> periodically to save a <code>.json</code> copy in <b>iPhone Files</b>.';
      } else if (desc && location.protocol === 'http:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        desc.innerHTML = 'Tap <b>Share ↑ → Add to Home Screen</b> for full-screen icon, or <b>Share ↑ → Save to Files</b> for offline use.';
      }
      b.hidden = false;
    }
  });
})();
