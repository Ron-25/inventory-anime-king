import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { TODOS } from './permisos.js';

const scryptAsync = promisify(scrypt);
const OPCIONES = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const DURACION_SESION = 30 * 24 * 60 * 60 * 1000;
const VENTANA = 15 * 60 * 1000;

const sha256 = (t) => createHash('sha256').update(t).digest('hex');

export async function cifrarClave(clave) {
  const sal = randomBytes(16);
  const hash = await scryptAsync(clave, sal, 32, OPCIONES);
  return `${sal.toString('hex')}:${hash.toString('hex')}`;
}

async function claveCorrecta(clave, guardada) {
  const [sal, hash] = guardada.split(':').map((x) => Buffer.from(x, 'hex'));
  return timingSafeEqual(await scryptAsync(clave, sal, 32, OPCIONES), hash);
}

// Cuenta intentos en memoria: basta porque la app corre en un solo proceso.
class Limite {
  constructor(max) { this.max = max; this.mapa = new Map(); }
  consumir(llave) {
    const ahora = Date.now();
    if (this.mapa.size > 5000) {
      for (const [k, v] of this.mapa) if (v.hasta < ahora) this.mapa.delete(k);
    }
    let v = this.mapa.get(llave);
    if (!v || v.hasta < ahora) this.mapa.set(llave, (v = { n: 0, hasta: ahora + VENTANA }));
    return ++v.n <= this.max;
  }
  limpiar(llave) { this.mapa.delete(llave); }
}

export function crearAuth(db, { seguro }) {
  const cookie = seguro ? '__Host-sesion' : 'sesion';
  const opcionesCookie = { httpOnly: true, secure: seguro, sameSite: 'strict', path: '/' };
  const porUsuario = new Limite(5);
  const porIp = new Limite(30);
  // Se compara contra esto cuando el usuario no existe, para tardar lo mismo.
  const claveFalsa = cifrarClave(randomBytes(16).toString('hex'));

  const buscarUsuario = db.prepare(`
    SELECT u.*, r.nombre AS rol, r.permisos, r.dueno FROM usuarios u JOIN roles r ON r.id = u.rol_id
    WHERE u.nombre = ? AND u.activo = 1`);
  const buscarSesion = db.prepare(`
    SELECT u.id, u.nombre, r.nombre AS rol, r.permisos, r.dueno
    FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id JOIN roles r ON r.id = u.rol_id
    WHERE s.token = ? AND s.vence_en > ? AND u.activo = 1`);

  // El dueño siempre puede todo, aunque después se agreguen permisos nuevos.
  const perfil = (u) => ({ id: u.id, nombre: u.nombre, rol: u.rol, dueno: !!u.dueno, permisos: u.dueno ? TODOS : JSON.parse(u.permisos) });

  const leerToken = (req) => {
    for (const parte of (req.headers.cookie ?? '').split(';')) {
      const i = parte.indexOf('=');
      if (parte.slice(0, i).trim() === cookie) return parte.slice(i + 1).trim();
    }
    return null;
  };

  return {
    async entrar(req, res) {
      const { usuario, clave } = req.body ?? {};
      if (typeof usuario !== 'string' || typeof clave !== 'string' || usuario.length > 50 || clave.length > 200) {
        return res.status(400).json({ error: 'Escribe tu usuario y tu contraseña.' });
      }
      const llave = `${req.ip}|${usuario.trim().toLowerCase()}`;
      if (!porIp.consumir(req.ip) || !porUsuario.consumir(llave)) {
        return res.status(429).json({ error: 'Demasiados intentos. Espera 15 minutos y vuelve a probar.' });
      }
      const u = buscarUsuario.get(usuario.trim());
      const bien = await claveCorrecta(clave, u?.clave ?? (await claveFalsa));
      if (!u || !bien) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });

      porUsuario.limpiar(llave);
      const token = randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM sesiones WHERE vence_en < ?').run(Date.now());
      db.prepare('INSERT INTO sesiones VALUES (?, ?, ?)').run(sha256(token), u.id, Date.now() + DURACION_SESION);
      res.cookie(cookie, token, { ...opcionesCookie, maxAge: DURACION_SESION });
      res.json(perfil(u));
    },
    salir(req, res) {
      const token = leerToken(req);
      if (token) db.prepare('DELETE FROM sesiones WHERE token = ?').run(sha256(token));
      res.clearCookie(cookie, opcionesCookie);
      res.json({ ok: true });
    },
    exigir(req, res, next) {
      const token = leerToken(req);
      const u = token && buscarSesion.get(sha256(token), Date.now());
      if (!u) return res.status(401).json({ error: 'Tu sesión terminó. Entra de nuevo.' });
      // Se lee en cada solicitud: si cambias un rol, aplica de inmediato.
      req.usuario = perfil(u);
      req.puede = (permiso) => req.usuario.permisos.includes(permiso);
      next();
    },
    soloDueno(req, res, next) {
      if (!req.usuario.dueno) return res.status(403).json({ error: 'Solo el dueño puede hacer esto.' });
      next();
    },
    requiere: (permiso) => (req, res, next) => {
      if (!req.puede(permiso)) return res.status(403).json({ error: 'Tu rol no tiene permiso para esto.' });
      next();
    },
  };
}
