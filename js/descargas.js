// js/descargas.js - Pestaña "Descargar música": habla con servidor-descargas (PC) y carga la canción en el exportador.
(function () {
  const $ = id => document.getElementById(id);
  const srv = $('dsrv'), tok = $('dtok'), q = $('dq'), st = $('dst');
  if (!srv) return;
  srv.value = localStorage.getItem('pbs_srv') || '';
  tok.value = localStorage.getItem('pbs_tok') || '';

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
        c.archivo.replace(/ \[[\w-]{11}\]\.\w+$/, ''), mb(c.bytes),
        boton('Usar', () => usar(c.archivo), 's'),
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
  if (srv.value && tok.value) conectar();
})();
