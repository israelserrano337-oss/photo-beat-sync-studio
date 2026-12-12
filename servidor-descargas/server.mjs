// Servidor de descargas para Photo Beat Sync (se ejecuta en el PC, sin dependencias).
// Uso: node server.mjs   (puerto 8765; variable PBS_PORT para cambiarlo)
// Requiere bin/yt-dlp.exe. FFmpeg es opcional (solo si el audio no viene ya en m4a).
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PBS_PORT) || 8765;
const BIBLIOTECA = process.env.PBS_LIBRARY || path.join(AQUI, 'biblioteca');
const YTDLP = process.env.PBS_YTDLP || path.join(AQUI, 'bin', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
const FFMPEG_DIR = process.env.PBS_FFMPEG_DIR || ''; // carpeta que contiene ffmpeg.exe (opcional)
const CONFIG = path.join(AQUI, 'config.json');
const EXT_AUDIO = new Set(['.m4a', '.mp3', '.opus', '.webm', '.ogg', '.wav', '.aac']);
const MIME = { '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.opus': 'audio/ogg', '.webm': 'audio/webm', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.aac': 'audio/aac' };

fs.mkdirSync(BIBLIOTECA, { recursive: true });

// Clave de acceso: el servidor queda abierto en la red local, así que se exige siempre.
let config = {};
try { config = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
if (!config.token) {
  config.token = crypto.randomBytes(4).toString('hex'); // 8 caracteres
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
}
const TOKEN = config.token;

const trabajos = new Map(); // id -> {estado, pct, titulo, archivo, error}

function ytdlpDisponible() { return fs.existsSync(YTDLP); }

function baseArgs() {
  const a = ['--no-warnings', '--no-playlist', '--js-runtimes', 'node', '--remote-components', 'ejs:github'];
  if (FFMPEG_DIR) a.push('--ffmpeg-location', FFMPEG_DIR);
  return a;
}

// URL permitida: solo YouTube / YouTube Music (evita usar el servidor como proxy abierto).
function urlValida(u) {
  try {
    const x = new URL(u);
    if (!['http:', 'https:'].includes(x.protocol)) return false;
    return /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be)$/.test(x.hostname);
  } catch { return false; }
}

function ejecutar(args, onLinea) {
  return new Promise((resolve, reject) => {
    const p = spawn(YTDLP, args, { windowsHide: true });
    let out = '', err = '';
    const leer = (buf, esErr) => {
      const s = buf.toString('utf8');
      if (esErr) err += s; else out += s;
      if (onLinea) s.split(/\r?\n/).forEach(l => l && onLinea(l));
    };
    p.stdout.on('data', b => leer(b, false));
    p.stderr.on('data', b => leer(b, true));
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').pop() || `yt-dlp salió con código ${code}`)));
  });
}

async function buscar(q) {
  const out = await ejecutar([...baseArgs(), '--flat-playlist', '-J', `ytsearch12:${q}`]);
  const datos = JSON.parse(out);
  return (datos.entries || []).filter(e => e && e.id).map(e => ({
    id: e.id,
    titulo: e.title || e.id,
    canal: e.uploader || e.channel || '',
    duracion: e.duration || 0,
    url: `https://music.youtube.com/watch?v=${e.id}`,
  }));
}

function iniciarDescarga(url) {
  const id = crypto.randomBytes(6).toString('hex');
  const t = { estado: 'en curso', pct: 0, titulo: '', archivo: '', error: '' };
  trabajos.set(id, t);
  const salida = path.join(BIBLIOTECA, '%(title).120B [%(id)s].%(ext)s');
  const args = [...baseArgs(), '-f', 'bestaudio[ext=m4a]/bestaudio', '--newline', '--windows-filenames',
    '--print', 'before_dl:TITULO:%(title)s', '--print', 'after_move:ARCHIVO:%(filepath)s',
    '--progress-template', 'download:PCT:%(progress._percent_str)s', '-o', salida, url];
  ejecutar(args, l => {
    if (l.startsWith('TITULO:')) t.titulo = l.slice(7);
    else if (l.startsWith('ARCHIVO:')) t.archivo = path.basename(l.slice(8).trim());
    else if (l.startsWith('PCT:')) t.pct = Math.min(100, parseFloat(l.slice(4)) || t.pct);
  }).then(() => { t.estado = 'listo'; t.pct = 100; })
    .catch(e => { t.estado = 'error'; t.error = String(e.message || e); });
  return id;
}

function biblioteca() {
  return fs.readdirSync(BIBLIOTECA)
    .filter(n => EXT_AUDIO.has(path.extname(n).toLowerCase()))
    .map(n => { const s = fs.statSync(path.join(BIBLIOTECA, n)); return { archivo: n, bytes: s.size, fecha: s.mtimeMs }; })
    .sort((a, b) => b.fecha - a.fecha);
}

function nombreSeguro(n) {
  const base = path.basename(decodeURIComponent(n));
  return EXT_AUDIO.has(path.extname(base).toLowerCase()) ? base : null;
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'X-Token, Content-Type, Range');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function cuerpo(req) {
  return new Promise((ok, ko) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 20000) { ko(new Error('Cuerpo demasiado grande')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { ko(e); } });
  });
}

function enviarArchivo(req, res, nombre) {
  const ruta = path.join(BIBLIOTECA, nombre);
  if (!fs.existsSync(ruta)) return json(res, 404, { error: 'No existe' });
  const { size } = fs.statSync(ruta);
  const tipo = MIME[path.extname(nombre).toLowerCase()] || 'application/octet-stream';
  const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (r) {
    let ini = r[1] === '' ? size - Number(r[2]) : Number(r[1]);
    let fin = r[1] !== '' && r[2] !== '' ? Number(r[2]) : size - 1;
    if (!(ini >= 0 && ini <= fin && fin < size)) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${ini}-${fin}/${size}`, 'Content-Length': fin - ini + 1 });
    return fs.createReadStream(ruta, { start: ini, end: fin }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Content-Length': size });
  fs.createReadStream(ruta).pipe(res);
}

const servidor = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const u = new URL(req.url, 'http://x');
  const ruta = u.pathname;
  try {
    if (ruta === '/api/ping') return json(res, 200, { ok: true, ytdlp: ytdlpDisponible() }); // sin clave: solo para detectar el servidor
    if ((req.headers['x-token'] || u.searchParams.get('token')) !== TOKEN) return json(res, 401, { error: 'Clave incorrecta' });
    if (!ytdlpDisponible() && ruta !== '/api/library' && !ruta.startsWith('/api/file/'))
      return json(res, 503, { error: 'Falta bin/yt-dlp.exe en el servidor' });

    if (ruta === '/api/search' && req.method === 'GET') {
      const q = (u.searchParams.get('q') || '').trim().slice(0, 150);
      if (!q) return json(res, 400, { error: 'Escribe algo que buscar' });
      return json(res, 200, { resultados: await buscar(q) });
    }
    if (ruta === '/api/download' && req.method === 'POST') {
      const { url } = await cuerpo(req);
      if (!urlValida(url)) return json(res, 400, { error: 'Solo se aceptan enlaces de YouTube / YouTube Music' });
      return json(res, 202, { id: iniciarDescarga(url) });
    }
    if (ruta.startsWith('/api/jobs/') && req.method === 'GET') {
      const t = trabajos.get(ruta.slice(10));
      return t ? json(res, 200, t) : json(res, 404, { error: 'Trabajo desconocido' });
    }
    if (ruta === '/api/library' && req.method === 'GET') return json(res, 200, { canciones: biblioteca() });
    if (ruta.startsWith('/api/file/')) {
      const n = nombreSeguro(ruta.slice(10));
      if (!n) return json(res, 400, { error: 'Nombre no válido' });
      if (req.method === 'DELETE') { fs.rmSync(path.join(BIBLIOTECA, n), { force: true }); return json(res, 200, { ok: true }); }
      return enviarArchivo(req, res, n);
    }
    json(res, 404, { error: 'Ruta desconocida' });
  } catch (e) {
    json(res, 500, { error: String(e.message || e) });
  }
});

servidor.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log('Servidor de descargas de Photo Beat Sync');
  console.log(`  Biblioteca : ${BIBLIOTECA}`);
  console.log(`  yt-dlp     : ${ytdlpDisponible() ? 'OK' : 'NO ENCONTRADO (pon yt-dlp.exe en servidor-descargas/bin)'}`);
  console.log(`  Clave      : ${TOKEN}`);
  ips.forEach(ip => console.log(`  Dirección  : http://${ip}:${PORT}`));
  console.log('Escribe la dirección y la clave en la pestaña "Descargar" de la app.');
});
