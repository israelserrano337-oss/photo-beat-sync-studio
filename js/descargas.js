// js/descargas.js - Pestaña "Descargar música": habla con servidor-descargas (PC) y carga la canción en el exportador.
(function () {
  const $ = id => document.getElementById(id);
  const srv = $('dsrv'), tok = $('dtok'), q = $('dq'), st = $('dst');
  if (!srv) return;
  srv.value = localStorage.getItem('pbs_srv') || '';
  tok.value = localStorage.getItem('pbs_tok') || '';

  // Evita que el pellizco de dos dedos encoja o amplíe la página (iOS)
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(n => document.addEventListener(n, e => e.preventDefault()));
  document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

  // Canciones guardadas en el iPhone: IndexedDB del WebView (sobrevive al cierre de la app)
  const BD = 'pbs_musica', TIENDA = 'canciones';
  const abrirBD = () => new Promise((ok, ko) => {
    const r = indexedDB.open(BD, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(TIENDA, { keyPath: 'nombre' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  async function tx(modo, fn) {
    const db = await abrirBD();
    return new Promise((ok, ko) => {
      const t = db.transaction(TIENDA, modo), st = t.objectStore(TIENDA), r = fn(st);
      t.oncomplete = () => { db.close(); ok(r && r.result); };
      t.onerror = t.onabort = () => { db.close(); ko(t.error); };
    });
  }
  const guardarLocal = (nombre, blob) => tx('readwrite', st => st.put({ nombre, blob, bytes: blob.size, fecha: Date.now() }));
  const listarLocal = () => tx('readonly', st => st.getAll()).then(l => (l || []).sort((a, b) => b.fecha - a.fecha));
  const leerLocal = nombre => tx('readonly', st => st.get(nombre));
  const borrarLocal = nombre => tx('readwrite', st => st.delete(nombre));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  const limpio = n => n.replace(/ \[[\w-]{11}\]\.\w+$/, '');
  const base = () => srv.value.trim().replace(/\/+$/, '');
  const dice = t => { st.textContent = t; };
  const mm = s => s ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '';
  const mb = b => (b / 1048576).toFixed(1) + ' MB';

  async function api(ruta, opts = {}) {
    const r = await fetch(base() + ruta, { ...opts, headers: { 'X-Token': tok.value.trim(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (!r.ok) {
      let m = 'Error ' + r.status;
      try { m = (await r.json()).error || m; } catch (e) {}
      throw new Error(m);
    }
    return r;
  }

  function boton(texto, fn, clase) {
    const b = document.createElement('button');
    b.textContent = texto;
    if (clase) b.className = clase;
    b.style.cssText = 'padding:6px 10px;width:auto;font-size:11px;flex-shrink:0';
    b.onclick = fn;
    return b;
  }
  function fila(titulo, detalle, ...botones) {
    const d = document.createElement('div');
    d.style.cssText = 'display:flex;gap:6px;align-items:center;background:#12121c;border:1px solid #222234;border-radius:6px;padding:6px';
    const t = document.createElement('div');
    t.style.cssText = 'flex:1;min-width:0;font-size:12px;color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    t.textContent = titulo;
    const s = document.createElement('div');
    s.style.cssText = 'font-size:10px;color:#94a3b8';
    s.textContent = detalle;
    const c = document.createElement('div');
    c.style.cssText = 'flex:1;min-width:0';
    c.append(t, s);
    d.append(c, ...botones);
    return d;
  }

  async function conectar() {
    localStorage.setItem('pbs_srv', srv.value.trim());
    localStorage.setItem('pbs_tok', tok.value.trim());
    dice('Conectando…');
    try {
      const p = await (await fetch(base() + '/api/ping')).json();
      await api('/api/library');
      dice(p.ytdlp ? 'Conectado ✔' : 'Conectado, pero al servidor le falta yt-dlp.exe');
      await refrescar();
    } catch (e) {
      dice('No se pudo conectar: ' + e.message + '. Comprueba que el PC y el iPhone están en la misma Wi-Fi.');
    }
  }

  async function refrescar() {
    const cont = $('dlib');
    cont.textContent = '';
    try {
      const { canciones } = await (await api('/api/library')).json();
      if (!canciones.length) { cont.textContent = 'Aún no hay canciones descargadas.'; return; }
      canciones.forEach(c => cont.append(fila(
        limpio(c.archivo), mb(c.bytes),
        boton('Usar', () => usar(c.archivo), 's'),
        boton('📱 Guardar', () => guardarEnIphone(c.archivo), 'v'),
        boton('🗑', async () => { await api('/api/file/' + encodeURIComponent(c.archivo), { method: 'DELETE' }); refrescar(); }, 'k'))));
    } catch (e) { cont.textContent = ''; }
  }

  async function usar(nombre) {
    dice('Pasando la canción al iPhone…');
    try {
      const r = await api('/api/file/' + encodeURIComponent(nombre));
      const blob = await r.blob();
      window.cargarAudio(new File([blob], nombre, { type: blob.type || 'audio/mp4' }));
      dice('Canción cargada en el exportador ✔');
    } catch (e) { dice('No se pudo cargar: ' + e.message); }
  }

  async function guardarEnIphone(nombre) {
    dice('Guardando en el iPhone…');
    try {
      const blob = await (await api('/api/file/' + encodeURIComponent(nombre))).blob();
      await guardarLocal(nombre, blob);
      dice('Guardada en el iPhone ✔ Ya puedes usarla sin el PC.');
      refrescarLocal();
    } catch (e) { dice('No se pudo guardar: ' + e.message); }
  }

  async function refrescarLocal() {
    const cont = $('dloc');
    cont.textContent = '';
    try {
      const l = await listarLocal();
      if (!l.length) { cont.textContent = 'Aún no hay canciones guardadas en el iPhone.'; return; }
      l.forEach(c => cont.append(fila(limpio(c.nombre), mb(c.bytes),
        boton('Usar', () => {
          window.cargarAudio(new File([c.blob], c.nombre, { type: c.blob.type || 'audio/mp4' }));
          dice('Canción cargada en el exportador ✔');
        }, 's'),
        boton('🗑', async () => { await borrarLocal(c.nombre); refrescarLocal(); }, 'k'))));
    } catch (e) { cont.textContent = 'No se pudo leer el almacenamiento: ' + e.message; }
  }

  async function descargar(url, titulo) {
    dice('Descargando ' + (titulo || '') + '…');
    try {
      const { id } = await (await api('/api/download', { method: 'POST', body: JSON.stringify({ url }) })).json();
      for (;;) {
        await new Promise(r => setTimeout(r, 1000));
        const t = await (await api('/api/jobs/' + id)).json();
        if (t.estado === 'error') throw new Error(t.error);
        if (t.estado === 'listo') break;
        dice('Descargando ' + (t.titulo || titulo || '') + ' · ' + Math.round(t.pct) + '%');
      }
      dice('Descarga lista ✔ Pulsa "Usar" en la biblioteca.');
      refrescar();
    } catch (e) { dice('Falló la descarga: ' + e.message); }
  }

  async function buscar() {
    const texto = q.value.trim();
    if (!texto) return;
    if (/^https?:\/\//i.test(texto)) return descargar(texto);
    const cont = $('dres');
    cont.textContent = '';
    dice('Buscando…');
    try {
      const { resultados } = await (await api('/api/search?q=' + encodeURIComponent(texto))).json();
      dice(resultados.length ? 'Elige una canción:' : 'Sin resultados.');
      resultados.forEach(r => cont.append(fila(r.titulo, [r.canal, mm(r.duracion)].filter(Boolean).join(' · '),
        boton('⬇', () => descargar(r.url, r.titulo), 'v'))));
    } catch (e) { dice('Falló la búsqueda: ' + e.message); }
  }

  $('dcon').onclick = conectar;
  $('dgo').onclick = buscar;
  q.addEventListener('keydown', e => { if (e.key === 'Enter') buscar(); });
  refrescarLocal();
  if (srv.value && tok.value) conectar();
})();
