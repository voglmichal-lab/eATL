/* eTechLog – photos attached to records (a photo of the paper CRS / work order, so the work need not be typed out).
   A photo is made smaller and re-encoded in the device (JPEG, longest side 2200 px, no EXIF / GPS), gets a SHA-256
   fingerprint and is kept in this device (IndexedDB) until it is on the server: Supabase Storage, private bucket "photos",
   where devices may only add and read – nobody can replace or delete a photo (supabase/photos.sql).
   The signed record carries only id, fingerprint and size of each photo. Every device fetches a photo when it is shown
   (and photos of the last weeks in advance, for the apron without signal) and checks the fingerprint.
   A photo attached in a form that was never signed stays a draft: it is not sent and is removed. */
(function () {
  'use strict';
  const BUCKET = 'photos', MAXPX = 2200, Q = 0.82, MAXN = 8;
  let ctx = { db: () => null, online: () => false, onChange: () => {} };
  const st = { pend: 0, err: null, up: false, fail: false };
  const urls = new Map(), bad = new Set(), busy = new Map();

  /* ---------- device store: meta (small, scanned) and blob (the JPEG) ---------- */
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('etl-photos', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'id' }); r.result.createObjectStore('blob') };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const rq = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) });
  const os = async (s, mode) => (await open()).transaction(s, mode || 'readonly').objectStore(s);
  const getMeta = async id => rq((await os('meta')).get(id));
  const allMeta = async () => rq((await os('meta')).getAll());
  const putMeta = async m => rq((await os('meta', 'readwrite')).put(m));
  const getBlob = async id => rq((await os('blob')).get(id));
  async function putBoth(m, b) {
    const d = await open();
    await new Promise((res, rej) => { const t = d.transaction(['meta', 'blob'], 'readwrite'); t.objectStore('meta').put(m); t.objectStore('blob').put(b, m.id); t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error) });
  }
  async function delBoth(id) {
    const d = await open();
    await new Promise(res => { const t = d.transaction(['meta', 'blob'], 'readwrite'); t.objectStore('meta').delete(id); t.objectStore('blob').delete(id); t.oncomplete = res; t.onerror = res; t.onabort = res });
    const u = urls.get(id); if (u) { URL.revokeObjectURL(u); urls.delete(id) }
  }

  /* ---------- making a photo ---------- */
  async function sha256(buf) {
    if (!(self.crypto && crypto.subtle)) throw new Error('Fotky potřebují zabezpečené spojení (https).');
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  async function decode(file) {
    // an <img> turns the photo upright by its EXIF orientation in every current browser
    const u = URL.createObjectURL(file);
    try { const im = new Image(); im.decoding = 'async'; im.src = u; await im.decode(); return im }
    catch (e) { if (self.createImageBitmap) return createImageBitmap(file); throw e }
    finally { setTimeout(() => URL.revokeObjectURL(u), 2000) }
  }
  const rnd = () => { try { return crypto.randomUUID().replace(/-/g, '').slice(0, 12) } catch (e) { return Math.random().toString(36).slice(2, 14) } };
  async function prepare(file) {
    if (!file || (file.type && !/^image\//.test(file.type))) throw new Error('Soubor není obrázek.');
    let img; try { img = await decode(file) } catch (e) { throw new Error('Fotku se nepodařilo načíst – zkuste ji vyfotit znovu.') }
    const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height; if (!w0 || !h0) throw new Error('Fotku se nepodařilo načíst.');
    const k = Math.min(1, MAXPX / Math.max(w0, h0)), w = Math.round(w0 * k), h = Math.round(h0 * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h); if (img.close) img.close();
    const blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Fotku se nepodařilo uložit.')), 'image/jpeg', Q));
    c.width = c.height = 0;
    const sha = await sha256(await blob.arrayBuffer());
    const id = 'ph-' + Date.now().toString(36) + '-' + rnd();
    await putBoth({ id, sha, size: blob.size, w, h, at: new Date().toISOString(), up: 0, draft: 1 }, blob);
    urls.set(id, URL.createObjectURL(blob));
    return { id, sha, size: blob.size, w, h };
  }
  // the record was signed: its photos go to the server
  async function commit(ids) { for (const id of ids || []) { const m = await getMeta(id); if (m && m.draft) { m.draft = 0; await putMeta(m) } } count(); setTimeout(upload, 50) }
  // removed from a form, or the form was closed without signing
  async function drop(ids) { for (const id of ids || []) { const m = await getMeta(id); if (m && m.draft) await delBoth(id) } }
  async function purge() { try { const old = new Date(Date.now() - 2 * 864e5).toISOString(); for (const m of await allMeta()) if (m.draft && m.at < old) await delBoth(m.id) } catch (e) { } }

  /* ---------- server ---------- */
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);
  const etxt = e => String(e && (e.message || e.error || e.statusCode) || e || '');
  const dup = e => /already exists|duplicate|409/i.test(etxt(e) + ' ' + (e && e.statusCode || ''));
  function msg(e) {
    const t = etxt(e);
    if (/bucket not found/i.test(t)) return 'Na serveru chybí úložiště fotek – v Supabase jednou spusťte supabase/photos.sql.';
    if (/row-level security|unauthori[sz]ed|403|permission/i.test(t)) return 'Server nepovolil uložit fotku – v Supabase jednou spusťte supabase/photos.sql.';
    if (/timeout|fetch|network|load failed/i.test(t)) return 'Server není dostupný – fotky se odešlou později.';
    return 'Fotku se nepodařilo odeslat: ' + t;
  }
  async function count() { try { st.pend = (await allMeta()).filter(m => !m.up && !m.draft).length } catch (e) { } ctx.onChange() }
  async function upload() {
    const db = ctx.db(); if (st.up || !db || !db.storage || !ctx.online()) { count(); return }
    st.up = true;
    try {
      const list = (await allMeta()).filter(m => !m.up && !m.draft).sort((a, b) => a.at < b.at ? -1 : 1); st.pend = list.length;
      for (const m of list) {
        const b = await getBlob(m.id); if (!b) continue;
        const { error } = await withTimeout(db.storage.from(BUCKET).upload(m.id + '.jpg', b, { contentType: 'image/jpeg', upsert: false, cacheControl: '31536000' }), 90000);
        if (error && !dup(error)) throw error;
        m.up = 1; m.sent = new Date().toISOString(); await putMeta(m); st.pend--; ctx.onChange();
      }
      st.err = null;
    } catch (e) { st.err = msg(e) }
    finally { st.up = false; count() }
  }
  // a photo shown here: from the device, or downloaded and checked against the fingerprint in the record
  function load(id, sha) {
    if (busy.has(id)) return busy.get(id);
    const p = (async () => {
      const m = await getMeta(id), b = m && await getBlob(id);
      if (b) { if (m.bad) bad.add(id); return b }
      const db = ctx.db(); if (!db || !db.storage || !ctx.online()) return null;
      const { data, error } = await withTimeout(db.storage.from(BUCKET).download(id + '.jpg'), 90000);
      if (error) { if (/not.?found|404|400/i.test(etxt(error) + ' ' + (error.statusCode || ''))) return null; throw error }
      const got = await sha256(await data.arrayBuffer()); const isBad = !!sha && got !== sha; if (isBad) bad.add(id);
      const blob = data.type === 'image/jpeg' ? data : new Blob([data], { type: 'image/jpeg' });
      await putBoth({ id, sha: got, want: sha || null, size: blob.size, at: new Date().toISOString(), up: 1, draft: 0, got: 1, bad: isBad ? 1 : 0 }, blob);
      return blob;
    })().finally(() => busy.delete(id));
    busy.set(id, p); return p;
  }
  async function prefetch(list) {
    if (!ctx.online()) return;
    for (const p of list || []) { try { if (!urls.has(p.id) && !(await getMeta(p.id))) await load(p.id, p.sha) } catch (e) { } if (!ctx.online()) return }
  }

  /* ---------- showing ---------- */
  const STATE = { loading: 'Načítám…', offline: 'Bez signálu – načte se později', missing: 'Zatím není na serveru', bad: 'Otisk nesouhlasí' };
  function mark(img, s) {
    const w = img.closest('.ph-th'); if (!w) return; w.dataset.state = s;
    const t = w.querySelector('.ph-st'); if (t) t.textContent = STATE[s] || '';
    if (s === 'bad') w.title = 'Fotka na serveru se liší od podepsaného záznamu (otisk SHA-256).';
  }
  async function hydrate(img) {
    const id = img.dataset.photo; if (!id) return;
    const s = img.closest('.ph-th') && img.closest('.ph-th').dataset.state;
    if (s === 'ok' || s === 'bad') { if (!img.getAttribute('src') && urls.has(id)) img.src = urls.get(id); return }
    if (urls.has(id)) { img.src = urls.get(id); mark(img, bad.has(id) ? 'bad' : 'ok'); return }
    mark(img, 'loading');
    try {
      const b = await load(id, img.dataset.sha);
      if (!b) { mark(img, ctx.online() ? 'missing' : 'offline'); return }
      if (!urls.has(id)) urls.set(id, URL.createObjectURL(b));
      img.src = urls.get(id); mark(img, bad.has(id) ? 'bad' : 'ok');
    } catch (e) { mark(img, ctx.online() ? 'missing' : 'offline') }
  }
  function hydrateAll(root) { (root || document).querySelectorAll('img[data-photo]').forEach(i => { if (!i.getAttribute('src')) hydrate(i) }) }
  // try again the ones that were not there (another device may have sent them meanwhile)
  function retry() { document.querySelectorAll('.ph-th[data-state="missing"],.ph-th[data-state="offline"]').forEach(w => { const i = w.querySelector('img[data-photo]'); if (i) { w.dataset.state = ''; hydrate(i) } }) }
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches && n.matches('img[data-photo]')) hydrate(n); else if (n.querySelector && n.querySelector('img[data-photo]')) hydrateAll(n) } })
    .observe(document.documentElement, { childList: true, subtree: true });

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = list => (list || []).map(p => p.id + ':' + (p.sha || '')).join(',');
  const dec = s => String(s || '').split(',').filter(Boolean).map(x => { const [id, sha] = x.split(':'); return { id, sha } });
  // thumbnails of a record (rm: removable in a form)
  function thumbs(list, o) {
    o = o || {}; if (!list || !list.length) return '';
    return `<div class="ph-grid${o.small ? ' small' : ''}" data-ph-set="${esc(enc(list))}">${list.map((p, i) => `<span class="ph-th" data-state=""><button type="button" class="ph-open" data-ph-open="${i}" aria-label="Foto ${i + 1}"><img data-photo="${esc(p.id)}" data-sha="${esc(p.sha || '')}" alt=""></button><span class="ph-st"></span>${o.rm ? `<button type="button" class="ph-rm" data-act="ph-rm" data-id="${esc(p.id)}" aria-label="Odebrat foto">×</button>` : ''}</span>`).join('')}</div>`;
  }
  // a small "photo · 2" mark in lists; opens the photos straight away
  function badge(list) { if (!list || !list.length) return ''; return `<button type="button" class="ph-badge" data-ph-ids="${esc(enc(list))}" aria-label="Foto CRS – ${list.length}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>${list.length}</button>` }

  /* full-screen viewer: tap = zoom to the real size (scroll to read), ‹ › between photos */
  let VW = null;
  function view(list, i) {
    close(); if (!list || !list.length) return; let k = Math.max(0, Math.min(list.length - 1, i || 0));
    const el = document.createElement('div'); el.className = 'ph-view'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Foto');
    el.innerHTML = `<div class="ph-vbar"><span class="ph-vn mono"></span><span class="ph-vst"></span><button type="button" class="btn sm" data-v="zoom">Zvětšit</button><button type="button" class="btn sm primary" data-v="close">Zavřít</button></div>
      <div class="ph-vbody"><img alt=""></div>${list.length > 1 ? '<button type="button" class="ph-vnav prev" data-v="prev" aria-label="Předchozí">‹</button><button type="button" class="ph-vnav next" data-v="next" aria-label="Další">›</button>' : ''}`;
    document.body.appendChild(el); VW = el;
    const img = el.querySelector('img'), n = el.querySelector('.ph-vn'), s = el.querySelector('.ph-vst');
    const show = async () => {
      el.classList.remove('zoom'); n.textContent = list.length > 1 ? (k + 1) + ' / ' + list.length : ''; img.removeAttribute('src'); s.textContent = 'Načítám…';
      const p = list[k]; try { const b = await load(p.id, p.sha); if (VW !== el) return; if (!b) { s.textContent = ctx.online() ? 'Zatím není na serveru' : 'Bez signálu – načte se později'; return }
        if (!urls.has(p.id)) urls.set(p.id, URL.createObjectURL(b)); img.src = urls.get(p.id); s.textContent = bad.has(p.id) ? 'Otisk nesouhlasí' : ''; s.classList.toggle('bad', bad.has(p.id)) } catch (e) { s.textContent = 'Fotku se nepodařilo načíst' }
    };
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-v]'); const v = b ? b.dataset.v : (e.target === img ? 'zoom' : '');
      if (v === 'close') close(); else if (v === 'prev') { k = (k + list.length - 1) % list.length; show() } else if (v === 'next') { k = (k + 1) % list.length; show() }
      else if (v === 'zoom') { el.classList.toggle('zoom'); const zb = el.querySelector('[data-v="zoom"]'); if (zb) zb.textContent = el.classList.contains('zoom') ? 'Celá fotka' : 'Zvětšit' }
    });
    show(); setTimeout(() => { const c = el.querySelector('[data-v="close"]'); if (c) c.focus() }, 30);
  }
  function close() { if (VW) { VW.remove(); VW = null } }
  document.addEventListener('keydown', e => { if (!VW) return; if (e.key === 'Escape') { e.stopPropagation(); close() } else if (e.key === 'ArrowRight') { const b = VW.querySelector('[data-v="next"]'); if (b) b.click() } else if (e.key === 'ArrowLeft') { const b = VW.querySelector('[data-v="prev"]'); if (b) b.click() } }, true);
  // opening photos is handled here, before the click reaches the row it sits in (a row opens its own detail)
  document.addEventListener('click', e => {
    const o = e.target.closest && e.target.closest('[data-ph-open],[data-ph-ids]'); if (!o) return;
    e.preventDefault(); e.stopPropagation();
    if (o.dataset.phIds) view(dec(o.dataset.phIds), 0);
    else { const g = o.closest('[data-ph-set]'); view(dec(g && g.dataset.phSet), +o.dataset.phOpen || 0) }
  }, true);
  window.addEventListener('online', () => { retry(); upload() });

  self.ETL_PHOTO = {
    MAXN, bind: o => { ctx = Object.assign(ctx, o || {}); purge(); count() },
    prepare, commit, drop, upload, prefetch, retry, thumbs, badge, view, close, hydrateAll,
    status: () => ({ pend: st.pend, err: st.err, sending: st.up }),
    meta: p => ({ id: p.id, sha: p.sha, size: p.size, w: p.w, h: p.h })
  };
})();
