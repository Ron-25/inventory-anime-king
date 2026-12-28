import express from 'express';
import sharp from 'sharp';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { cifrarClave, crearAuth } from './auth.js';
import { PERMISOS, SOLO_QR, TODOS, limpiarPermisos } from './permisos.js';

const PUBLICO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');
const LECTOR_QR = createRequire(import.meta.url).resolve('jsqr/dist/jsQR.js');
const MAX_DINERO = 1e10; // centavos
const MAX_CANTIDAD = 100_000;
const HORA = 60 * 60 * 1000;
const TURNO_ABIERTO = 16 * HORA; // pasado este tiempo sin salida, se entiende que se olvidó marcarla

class ErrorUsuario extends Error {
  constructor(mensaje, estado = 400) { super(mensaje); this.estado = estado; }
}

function entero(v, min, max, mensaje) {
  if (!Number.isInteger(v) || v < min || v > max) throw new ErrorUsuario(mensaje);
  return v;
}
const dinero = (v, campo) => entero(v, 0, MAX_DINERO, `Revisa ${campo}.`);
function uuid(v) {
  if (typeof v !== 'string' || !/^[0-9a-f]{32}$/.test(v)) throw new ErrorUsuario('Solicitud inválida.');
  return v;
}
function nombre(v) {
  const n = typeof v === 'string' ? v.trim() : '';
  if (!n || n.length > 120) throw new ErrorUsuario('Ponle un nombre al producto (máximo 120 letras).');
  return n;
}

export function crearApp({ db, dirDatos, seguro = true, proxy = false, moneda = 'USD', decimales = 2, vision = null }) {
  const app = express();
  const auth = crearAuth(db, { seguro });
  const dirFotos = path.resolve(dirDatos, 'fotos');
  app.disable('x-powered-by');
  app.set('trust proxy', proxy ? 1 : false);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    if (seguro) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.get('/salud', (req, res) => { db.prepare('SELECT 1').get(); res.json({ ok: true }); });

  app.use('/fotos', auth.exigir, express.static(dirFotos, { index: false, immutable: true, maxAge: '1y',
    setHeaders: (res) => res.set('Cache-Control', 'private, max-age=31536000, immutable') }));
  app.use('/fuentes', express.static(path.join(PUBLICO, 'fuentes'), { immutable: true, maxAge: '1y' }));
  app.get('/jsqr.js', (req, res) => res.sendFile(LECTOR_QR, { maxAge: '1d' }));
  // El panel es la misma app con otras secciones; los datos los protege cada ruta de /api.
  app.get('/admin', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(PUBLICO, 'index.html')));
  app.use(express.static(PUBLICO, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Otro sitio no puede mandar este encabezado sin permiso CORS: frena ataques CSRF.
    if (req.method !== 'GET' && req.get('X-Anime-King') !== '1') throw new ErrorUsuario('Solicitud no permitida.', 403);
    next();
  });
  api.get('/config', (req, res) => res.json({ moneda, decimales, buscarConFoto: Boolean(vision) }));
  api.post('/entrar', express.json({ limit: '2kb' }), auth.entrar);
  api.post('/salir', auth.salir);

  api.use(auth.exigir);
  api.use(express.json({ limit: '20kb' }));
  api.get('/yo', (req, res) => res.json(req.usuario));

  // ---------- roles y usuarios (solo el dueño) ----------
  const claveNueva = (v) => {
    if (typeof v !== 'string' || v.length < 10 || v.length > 200) throw new ErrorUsuario('La contraseña debe tener 10 caracteres o más.');
    return cifrarClave(v);
  };
  const corto = (v, mensaje) => {
    const n = typeof v === 'string' ? v.trim() : '';
    if (!n || n.length > 50) throw new ErrorUsuario(mensaje);
    return n;
  };
  const leerRol = (id) => {
    const r = db.prepare('SELECT * FROM roles WHERE id = ?').get(Number(id) || 0);
    if (!r) throw new ErrorUsuario('Elige un rol.', 404);
    return r;
  };
  const leerUsuario = (id) => {
    const u = db.prepare('SELECT id, nombre, rol_id FROM usuarios WHERE id = ? AND activo = 1').get(Number(id) || 0);
    if (!u) throw new ErrorUsuario('Ese usuario ya no existe.', 404);
    return u;
  };
  const cerrarSesiones = db.prepare('DELETE FROM sesiones WHERE usuario_id = ?');
  api.use(['/usuarios', '/roles'], auth.soloDueno);

  api.get('/roles', (req, res) => {
    const roles = db.prepare(`SELECT r.id, r.nombre, r.permisos, r.dueno, COUNT(u.id) AS usuarios
      FROM roles r LEFT JOIN usuarios u ON u.rol_id = r.id AND u.activo = 1 GROUP BY r.id ORDER BY r.dueno DESC, r.nombre COLLATE NOCASE`).all();
    res.json({ catalogo: PERMISOS, roles: roles.map((r) => ({ ...r, dueno: !!r.dueno, permisos: r.dueno ? TODOS : JSON.parse(r.permisos) })) });
  });
  const guardarRol = (req, id) => {
    const n = corto(req.body?.nombre, 'Ponle un nombre al rol.');
    const permisos = limpiarPermisos(req.body?.permisos);
    if (!permisos) throw new ErrorUsuario('Solicitud inválida.');
    if (db.prepare('SELECT 1 FROM roles WHERE nombre = ? AND id <> ?').get(n, id ?? 0)) throw new ErrorUsuario('Ya hay un rol con ese nombre.', 409);
    if (id) db.prepare('UPDATE roles SET nombre = ?, permisos = ? WHERE id = ?').run(n, JSON.stringify(permisos), id);
    else db.prepare('INSERT INTO roles (nombre, permisos) VALUES (?, ?)').run(n, JSON.stringify(permisos));
  };
  const rolEditable = (id) => {
    const r = leerRol(id);
    if (r.dueno) throw new ErrorUsuario('El rol de dueño no se puede cambiar.', 409);
    return r;
  };
  api.post('/roles', (req, res) => { guardarRol(req); res.status(201).json({ ok: true }); });
  api.put('/roles/:id', (req, res) => { guardarRol(req, rolEditable(req.params.id).id); res.json({ ok: true }); });
  api.delete('/roles/:id', (req, res) => {
    const r = rolEditable(req.params.id);
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM usuarios WHERE rol_id = ? AND activo = 1').get(r.id)) {
        throw new ErrorUsuario('Hay usuarios con este rol. Cámbiales el rol primero.', 409);
      }
      db.prepare('UPDATE usuarios SET rol_id = NULL WHERE rol_id = ?').run(r.id);
      db.prepare('DELETE FROM roles WHERE id = ?').run(r.id);
    })();
    res.json({ ok: true });
  });

  api.get('/usuarios', (req, res) => {
    res.json(db.prepare(`SELECT u.id, u.nombre, u.rol_id, r.nombre AS rol FROM usuarios u JOIN roles r ON r.id = u.rol_id
      WHERE u.activo = 1 ORDER BY r.dueno DESC, u.nombre COLLATE NOCASE`).all());
  });
  api.post('/usuarios', async (req, res) => {
    const n = corto(req.body?.nombre, 'Escribe el nombre del usuario.');
    const clave = await claveNueva(req.body.clave);
    // Si ya tuvo acceso antes, se reactiva su cuenta y conserva su historial.
    const r = db.prepare(`INSERT INTO usuarios (nombre, clave, rol_id) VALUES (?, ?, ?)
      ON CONFLICT(nombre) DO UPDATE SET clave = excluded.clave, rol_id = excluded.rol_id, activo = 1 WHERE activo = 0`)
      .run(n, clave, leerRol(req.body.rol_id).id);
    if (!r.changes) throw new ErrorUsuario('Ya hay alguien con ese nombre.', 409);
    res.status(201).json({ ok: true });
  });
  api.put('/usuarios/:id', async (req, res) => {
    const clave = req.body?.clave ? await claveNueva(req.body.clave) : null;
    const u = leerUsuario(req.params.id);
    const rol = leerRol(req.body?.rol_id);
    // Nadie se quita su propio rol: así siempre queda al menos un dueño.
    if (u.id === req.usuario.id && rol.id !== u.rol_id) throw new ErrorUsuario('No puedes cambiar tu propio rol.', 409);
    db.prepare('UPDATE usuarios SET rol_id = ?, clave = COALESCE(?, clave) WHERE id = ?').run(rol.id, clave, u.id);
    if (clave) cerrarSesiones.run(u.id);
    res.json({ ok: true });
  });
  api.delete('/usuarios/:id', (req, res) => {
    const u = leerUsuario(req.params.id);
    if (u.id === req.usuario.id) throw new ErrorUsuario('No puedes quitarte el acceso a ti.', 409);
    db.prepare('UPDATE usuarios SET activo = 0 WHERE id = ?').run(u.id);
    cerrarSesiones.run(u.id);
    res.json({ ok: true });
  });

  // ---------- productos ----------
  const CAMPOS = 'id, nombre, foto, costo, precio, stock';
  const leer = db.prepare(`SELECT ${CAMPOS} FROM productos WHERE id = ? AND archivado_en IS NULL`);
  const producto = (id) => {
    const p = leer.get(Number(id) || 0);
    if (!p) throw new ErrorUsuario('Ese producto ya no existe.', 404);
    return p;
  };

  // El costo solo sale del servidor si el rol lo permite.
  const visible = (req, p) => (p && !req.puede('costos.ver') ? { ...p, costo: null } : p);

  const insertarMov = db.prepare(`
    INSERT INTO movimientos (uuid, producto_id, usuario_id, tipo, cantidad, precio, costo, costo_antes, costo_despues, creado_en)
    VALUES (@uuid, @producto_id, @usuario_id, @tipo, @cantidad, @precio, @costo, @costo_antes, @costo_despues, @creado_en)`);

  function mover({ uuid, p, usuario_id, tipo, cantidad, monto }) {
    let { stock, costo } = p;
    const antes = costo;
    if (tipo === 'entrada') {
      // Costo promedio: mezcla lo que ya había con lo que llega.
      costo = Math.round((stock * costo + cantidad * monto) / (stock + cantidad));
      stock += cantidad;
      entero(stock, 0, MAX_CANTIDAD, 'Es demasiada cantidad.');
    } else {
      if (cantidad > stock) {
        throw new ErrorUsuario(stock === 0 ? 'Ya no queda ninguno.' : `Solo quedan ${stock}.`, 409);
      }
      stock -= cantidad;
    }
    db.prepare('UPDATE productos SET stock = ?, costo = ? WHERE id = ?').run(stock, costo, p.id);
    return insertarMov.run({
      uuid, producto_id: p.id, usuario_id, tipo, cantidad,
      precio: tipo === 'venta' ? monto : 0,
      costo: tipo === 'entrada' ? monto : antes,
      costo_antes: antes, costo_despues: costo, creado_en: Date.now(),
    }).lastInsertRowid;
  }

  api.get('/productos', (req, res) => {
    res.json(db.prepare(`SELECT ${CAMPOS} FROM productos WHERE archivado_en IS NULL ORDER BY nombre COLLATE NOCASE`).all().map((p) => visible(req, p)));
  });

  api.post('/productos', auth.requiere('productos.crear'), (req, res) => {
    const b = req.body ?? {};
    const d = {
      uuid: uuid(b.uuid), nombre: nombre(b.nombre),
      costo: dinero(b.costo, 'lo que te costó'), precio: dinero(b.precio, 'el precio de venta'), creado_en: Date.now(),
    };
    const cantidad = entero(b.cantidad, 0, MAX_CANTIDAD, 'Revisa la cantidad.');
    const p = db.transaction(() => {
      const previo = db.prepare('SELECT id FROM productos WHERE uuid = ?').get(d.uuid);
      if (previo) return producto(previo.id);
      const id = db.prepare(`INSERT INTO productos (uuid, nombre, costo, precio, creado_en)
        VALUES (@uuid, @nombre, @costo, @precio, @creado_en)`).run(d).lastInsertRowid;
      if (cantidad) mover({ uuid: randomBytes(16).toString('hex'), p: producto(id), usuario_id: req.usuario.id, tipo: 'entrada', cantidad, monto: d.costo });
      return producto(id);
    })();
    res.status(201).json(visible(req, p));
  });

  api.put('/productos/:id', auth.requiere('productos.editar'), (req, res) => {
    const p = producto(req.params.id);
    const b = req.body ?? {};
    db.prepare('UPDATE productos SET nombre = ?, costo = ?, precio = ? WHERE id = ?')
      .run(nombre(b.nombre), req.puede('costos.ver') ? dinero(b.costo, 'lo que te costó') : p.costo, dinero(b.precio, 'el precio de venta'), p.id);
    res.json(visible(req, producto(p.id)));
  });

  api.delete('/productos/:id', auth.requiere('productos.eliminar'), (req, res) => {
    db.prepare('UPDATE productos SET archivado_en = ? WHERE id = ?').run(Date.now(), producto(req.params.id).id);
    res.json({ ok: true });
  });

  const puedeFoto = (req, res, next) => {
    // Quien agrega un producto puede ponerle su primera foto; cambiarla ya es editar.
    const primera = req.puede('productos.crear') && !producto(req.params.id).foto;
    return primera ? next() : auth.requiere('productos.editar')(req, res, next);
  };
  api.put('/productos/:id/foto', puedeFoto, express.raw({ type: 'image/*', limit: '12mb' }), async (req, res) => {
    const p = producto(req.params.id);
    if (!Buffer.isBuffer(req.body)) throw new ErrorUsuario('Ese archivo no es una foto.');
    const base = randomBytes(16).toString('hex');
    let grande, chica;
    try {
      const opciones = { limitInputPixels: 50_000_000 };
      const { format } = await sharp(req.body, opciones).metadata();
      if (!['jpeg', 'png', 'webp', 'heif', 'gif'].includes(format)) throw new Error('formato');
      // Se vuelve a codificar: borra ubicación GPS y cualquier cosa escondida en el archivo.
      const img = sharp(req.body, opciones).rotate();
      [grande, chica] = await Promise.all([
        img.clone().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
        img.clone().resize(400, 400, { fit: 'cover' }).webp({ quality: 74 }).toBuffer(),
      ]);
    } catch {
      throw new ErrorUsuario('No se pudo leer esa foto. Prueba con otra.');
    }
    await Promise.all([
      fs.writeFile(path.join(dirFotos, `${base}.webp`), grande),
      fs.writeFile(path.join(dirFotos, `${base}-m.webp`), chica),
    ]);
    const anterior = producto(p.id).foto;
    db.prepare('UPDATE productos SET foto = ? WHERE id = ?').run(base, p.id);
    if (anterior) {
      vision?.olvidar(anterior);
      await Promise.all(['', '-m'].map((s) => fs.rm(path.join(dirFotos, `${anterior}${s}.webp`), { force: true })));
    }
    // La huella se saca aparte para no hacer esperar a quien subió la foto.
    vision?.indexar(base).catch((e) => console.error('No se pudo sacar la huella de la foto:', e.message));
    res.json(visible(req, producto(p.id)));
  });

  // Toma una foto y dice qué productos se parecen. Cualquiera con sesión puede buscar.
  api.post('/buscar-con-foto', express.raw({ type: 'image/*', limit: '12mb' }), async (req, res) => {
    if (!vision) throw new ErrorUsuario('Buscar con foto no está activo en este servidor.', 503);
    if (!Buffer.isBuffer(req.body)) throw new ErrorUsuario('Ese archivo no es una foto.');
    let formato;
    try {
      ({ format: formato } = await sharp(req.body, { limitInputPixels: 50_000_000 }).metadata());
    } catch { /* se avisa abajo */ }
    if (!['jpeg', 'png', 'webp', 'heif'].includes(formato)) throw new ErrorUsuario('No se pudo leer esa foto. Prueba con otra.');
    let parecidos;
    try {
      parecidos = await vision.buscar(req.body);
    } catch {
      throw new ErrorUsuario('No se pudo leer esa foto. Prueba con otra.');
    }
    if (!parecidos) throw new ErrorUsuario('Hay muchas búsquedas a la vez. Prueba en un momento.', 503);
    res.json({ parecidos, sinHuella: vision.pendientes() });
  });

  // ---------- movimientos ----------
  api.post('/movimientos', (req, res) => {
    const b = req.body ?? {};
    const id = uuid(b.uuid);
    if (!['entrada', 'venta', 'perdida'].includes(b.tipo)) throw new ErrorUsuario('Solicitud inválida.');
    if (!req.puede({ entrada: 'entradas.crear', venta: 'ventas.crear', perdida: 'perdidas.crear' }[b.tipo])) {
      throw new ErrorUsuario('Tu rol no tiene permiso para esto.', 403);
    }
    const cantidad = entero(b.cantidad, 1, MAX_CANTIDAD, 'La cantidad debe ser 1 o más.');
    // Quien no ve costos anota la entrada al costo que ya tenía el producto.
    const sinCosto = b.tipo === 'entrada' && !req.puede('costos.ver');
    const monto = b.tipo === 'perdida' || sinCosto ? 0 : dinero(b.monto, 'el precio');
    const r = db.transaction(() => {
      // Si el celular reintenta por mala señal, no se anota dos veces.
      const previo = db.prepare('SELECT id, producto_id FROM movimientos WHERE uuid = ?').get(id);
      if (previo) return { id: previo.id, producto: leer.get(previo.producto_id) };
      const p = producto(b.producto_id);
      const mov = mover({ uuid: id, p, usuario_id: req.usuario.id, tipo: b.tipo, cantidad, monto: sinCosto ? p.costo : monto });
      return { id: mov, producto: producto(p.id) };
    })();
    res.status(201).json({ ...r, producto: visible(req, r.producto) });
  });

  api.get('/movimientos', (req, res) => {
    const antes = Number(req.query.antes) || Number.MAX_SAFE_INTEGER;
    const solo = req.puede('movimientos.todos') ? null : req.usuario.id;
    res.json(db.prepare(`
      SELECT m.id, m.tipo, m.cantidad, m.precio, m.costo, m.creado_en, m.anulado_en,
             p.nombre, p.foto, u.nombre AS usuario
      FROM movimientos m JOIN productos p ON p.id = m.producto_id LEFT JOIN usuarios u ON u.id = m.usuario_id
      WHERE m.id < ? AND (? IS NULL OR m.usuario_id = ?) ORDER BY m.id DESC LIMIT 50`).all(antes, solo, solo).map((m) => visible(req, m)));
  });

  api.post('/movimientos/:id/anular', auth.requiere('movimientos.anular'), (req, res) => {
    db.transaction(() => {
      const m = db.prepare('SELECT * FROM movimientos WHERE id = ?').get(Number(req.params.id) || 0);
      if (!m || (!req.puede('movimientos.todos') && m.usuario_id !== req.usuario.id)) throw new ErrorUsuario('Ese movimiento no existe.', 404);
      if (m.anulado_en) return;
      const p = db.prepare('SELECT * FROM productos WHERE id = ?').get(m.producto_id);
      let { stock, costo } = p;
      if (m.tipo === 'entrada') {
        const posterior = db.prepare('SELECT 1 FROM movimientos WHERE producto_id = ? AND id > ? AND anulado_en IS NULL').get(p.id, m.id);
        if (posterior || stock < m.cantidad) {
          throw new ErrorUsuario('Este producto tiene movimientos después de esta entrada. Anula esos primero.', 409);
        }
        stock -= m.cantidad;
        if (costo === m.costo_despues) costo = m.costo_antes; // si lo editaron a mano, se respeta
      } else {
        costo = Math.round((stock * costo + m.cantidad * m.costo) / (stock + m.cantidad));
        stock += m.cantidad;
      }
      db.prepare('UPDATE productos SET stock = ?, costo = ? WHERE id = ?').run(stock, costo, p.id);
      db.prepare('UPDATE movimientos SET anulado_en = ? WHERE id = ?').run(Date.now(), m.id);
    })();
    res.json({ ok: true });
  });

  // ---------- gastos generales ----------
  const CATEGORIAS = ['alquiler', 'envios', 'servicios', 'otro'];
  const fecha = (v, mensaje) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 0) throw new ErrorUsuario(mensaje);
    return n;
  };
  const SELECT_GASTO = `SELECT g.id, g.fecha, g.categoria, g.monto, g.nota, g.creado_en, g.anulado, g.anulado_en, u.nombre AS creado_por,
      (SELECT s.nombre FROM movimientos_socio m JOIN socios s ON s.id = m.socio_id WHERE m.gasto_id = g.id) AS pagado_por
    FROM gastos_generales g LEFT JOIN usuarios u ON u.id = g.creado_por`;
  const leerGasto = db.prepare(`${SELECT_GASTO} WHERE g.id = ?`);
  const gasto = (id) => {
    const g = leerGasto.get(Number(id) || 0);
    if (!g) throw new ErrorUsuario('Ese gasto no existe.', 404);
    return { ...g, anulado: !!g.anulado };
  };

  api.get('/gastos', auth.requiere('gastos.ver'), (req, res) => {
    const q = req.query;
    const desde = q.desde ? fecha(q.desde, 'Revisa la fecha inicial.') : 0;
    const hasta = q.hasta ? fecha(q.hasta, 'Revisa la fecha final.') : Number.MAX_SAFE_INTEGER;
    const categoria = q.categoria || null;
    if (categoria && !CATEGORIAS.includes(categoria)) throw new ErrorUsuario('Esa categoría no existe.');
    res.json(db.prepare(`${SELECT_GASTO}
      WHERE g.fecha >= ? AND g.fecha < ? AND (? IS NULL OR g.categoria = ?)
      ORDER BY g.fecha DESC, g.id DESC LIMIT 500`).all(desde, hasta, categoria, categoria).map((g) => ({ ...g, anulado: !!g.anulado })));
  });

  api.post('/gastos', auth.requiere('gastos.gestionar'), (req, res) => {
    const b = req.body ?? {};
    const id = uuid(b.uuid);
    if (!CATEGORIAS.includes(b.categoria)) throw new ErrorUsuario('Elige una categoría.');
    const monto = entero(b.monto, 1, MAX_DINERO, 'Revisa el monto.');
    const nota = b.nota == null ? '' : typeof b.nota === 'string' ? b.nota.trim() : null;
    if (nota === null || nota.length > 300) throw new ErrorUsuario('La nota puede tener máximo 300 letras.');
    const ahora = Date.now();
    const f = b.fecha == null ? ahora : entero(b.fecha, 0, Number.MAX_SAFE_INTEGER, 'Revisa la fecha.');
    // Si lo pagó un socio de su bolsillo, también queda a favor suyo.
    if (b.socio_id != null && !req.puede('socios.gestionar')) throw new ErrorUsuario('Tu rol no tiene permiso para esto.', 403);
    const gid = db.transaction(() => {
      // Si el celular reintenta por mala señal, no se anota dos veces.
      const previo = db.prepare('SELECT id FROM gastos_generales WHERE uuid = ?').get(id);
      if (previo) return previo.id;
      const nuevo = db.prepare(`INSERT INTO gastos_generales (uuid, fecha, categoria, monto, nota, creado_por, creado_en)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, f, b.categoria, monto, nota, req.usuario.id, ahora).lastInsertRowid;
      if (b.socio_id != null) aFavorDeSocio({ socio_id: b.socio_id, tipo: 'gasto', monto, fecha: f, nota: nota || null, usuario_id: req.usuario.id, gasto_id: nuevo });
      return nuevo;
    })();
    res.status(201).json(gasto(gid));
  });

  api.post('/gastos/:id/anular', auth.requiere('gastos.gestionar'), (req, res) => {
    const g = gasto(req.params.id);
    if (!g.anulado) {
      db.transaction(() => {
        db.prepare('UPDATE gastos_generales SET anulado = 1, anulado_en = ? WHERE id = ? AND anulado = 0').run(Date.now(), g.id);
        db.prepare('UPDATE movimientos_socio SET anulado_en = ? WHERE gasto_id = ? AND anulado_en IS NULL').run(Date.now(), g.id);
      })();
    }
    res.json({ ok: true });
  });

  // ---------- ganancias ----------
  api.get('/resumen', auth.requiere('ganancias.ver'), (req, res) => {
    const desde = Number(req.query.desde) || 0; // lo calcula el celular, con su hora local
    const periodo = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN tipo = 'venta' THEN cantidad * precio END), 0) AS ventas,
             COALESCE(SUM(CASE WHEN tipo = 'venta' THEN cantidad * costo END), 0) AS costo,
             COALESCE(SUM(CASE WHEN tipo = 'perdida' THEN cantidad * costo END), 0) AS perdidas,
             COALESCE(SUM(CASE WHEN tipo = 'venta' THEN cantidad END), 0) AS unidades
      FROM movimientos WHERE anulado_en IS NULL AND creado_en >= ?`).get(desde);
    const inventario = db.prepare(`
      SELECT COALESCE(SUM(stock), 0) AS unidades, COALESCE(SUM(stock * costo), 0) AS costo,
             COALESCE(SUM(stock * precio), 0) AS venta
      FROM productos WHERE archivado_en IS NULL`).get();
    const mejores = db.prepare(`
      SELECT p.nombre, p.foto, SUM(m.cantidad) AS unidades, SUM(m.cantidad * (m.precio - m.costo)) AS ganancia
      FROM movimientos m JOIN productos p ON p.id = m.producto_id
      WHERE m.tipo = 'venta' AND m.anulado_en IS NULL AND m.creado_en >= ?
      GROUP BY p.id ORDER BY ganancia DESC LIMIT 5`).all(desde);
    // Límites de cada día según la hora del celular: n+1 marcas dan n días.
    const marcas = String(req.query.dias ?? '').split(',').map(Number).slice(0, 8);
    if (!marcas.every(Number.isSafeInteger)) throw new ErrorUsuario('Solicitud inválida.');
    const porDia = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN tipo = 'venta' THEN cantidad * precio END), 0) AS ventas,
             COALESCE(SUM(CASE WHEN tipo = 'venta' THEN cantidad * (precio - costo) WHEN tipo = 'perdida' THEN -cantidad * costo END), 0) AS ganancia,
             COALESCE(SUM(CASE WHEN tipo = 'perdida' THEN cantidad * costo END), 0) AS perdidas,
             COALESCE(SUM(CASE WHEN tipo = 'venta' THEN cantidad END), 0) AS unidades
      FROM movimientos WHERE anulado_en IS NULL AND creado_en >= ? AND creado_en < ?`);
    const dias = marcas.slice(1).map((fin, i) => porDia.get(marcas[i], fin));
    const gastos = db.prepare('SELECT COALESCE(SUM(monto), 0) FROM gastos_generales WHERE anulado = 0 AND fecha >= ?').pluck().get(desde);
    const ganancia = periodo.ventas - periodo.costo - periodo.perdidas;
    res.json({ dias, periodo: { ...periodo, ganancia, gastos, ganancia_neta: ganancia - gastos }, inventario, mejores });
  });

  // ---------- asistencia ----------
  // El QR de la tienda cambia cada 15 segundos y sirve máximo 45: una foto guardada ya no funciona.
  const PASO_QR = 15_000;
  const secretoQr = randomBytes(32); // nuevo en cada arranque; la pantalla pide otro código sola
  const codigoQr = (paso) => createHmac('sha256', secretoQr).update(String(paso)).digest('base64url').slice(0, 22);
  function revisarQr(codigo) {
    const paso = Math.floor(Date.now() / PASO_QR);
    const dado = Buffer.from(typeof codigo === 'string' ? codigo : '');
    const vale = [0, 1, 2].some((n) => { const c = Buffer.from(codigoQr(paso - n)); return c.length === dado.length && timingSafeEqual(c, dado); });
    if (!vale) throw new ErrorUsuario(codigo ? 'Ese código ya venció. Escanea el que se ve ahora en la tienda.' : 'Escanea el QR de la tienda para marcar.');
  }
  api.get('/asistencia/qr', auth.requiere('asistencia.qr'), async (req, res) => {
    const origen = String(req.query.origen ?? '');
    if (!/^https?:\/\/[\w.:[\]-]{1,200}$/.test(origen)) throw new ErrorUsuario('Solicitud inválida.');
    // Lleva la dirección de la app: también funciona con la cámara normal del celular.
    const url = `${origen}/#qr=${codigoQr(Math.floor(Date.now() / PASO_QR))}`;
    res.json({ url, svg: await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }) });
  });

  // El dueño y la pantalla del QR no marcan: la lista es de los colaboradores.
  const colaborador = (id) => {
    const u = db.prepare('SELECT u.id FROM usuarios u JOIN roles r ON r.id = u.rol_id WHERE u.id = ? AND u.activo = 1 AND r.dueno = 0 AND r.permisos <> ?').get(Number(id) || 0, SOLO_QR);
    if (!u) throw new ErrorUsuario('Ese colaborador no está en la lista.', 404);
    return u;
  };
  const turnoAbierto = db.prepare('SELECT id, entrada, almuerzo_inicio, almuerzo_fin FROM turnos WHERE usuario_id = ? AND salida IS NULL AND entrada > ? ORDER BY entrada DESC LIMIT 1');

  api.get('/asistencia', (req, res) => {
    const ahora = Date.now();
    const desde = Number(req.query.desde), hasta = Number(req.query.hasta); // los calcula el celular, con su hora local
    if (!Number.isSafeInteger(desde) || !Number.isSafeInteger(hasta) || hasta <= desde || hasta - desde > 32 * 24 * HORA) {
      throw new ErrorUsuario('Solicitud inválida.');
    }
    const solo = req.puede('asistencia.todos') ? null : req.usuario.id;
    // Un turno cuenta el día en que empezó. Si alguien entró anoche y sigue, también sale hoy.
    const turnos = db.prepare(`
      SELECT t.id, t.usuario_id, t.entrada, t.salida, t.almuerzo_inicio, t.almuerzo_fin, a.nombre AS anotado_por
      FROM turnos t LEFT JOIN usuarios a ON a.id = t.anotado_por
      WHERE (@solo IS NULL OR t.usuario_id = @solo)
        AND ((t.entrada >= @desde AND t.entrada < @hasta)
          OR (t.salida IS NULL AND t.entrada > @limite AND @ahora >= @desde AND @ahora < @hasta))
      ORDER BY t.entrada`).all({ solo, desde, hasta, ahora, limite: ahora - TURNO_ABIERTO })
      .map((t) => ({ ...t, en_curso: t.salida === null && t.entrada > ahora - TURNO_ABIERTO }));
    const verPagos = req.puede('pagos.gestionar');
    const condiciones = new Map();
    for (const c of db.prepare('SELECT * FROM condiciones WHERE ? IS NULL OR usuario_id = ? ORDER BY desde').all(solo, solo)) {
      if (!condiciones.has(c.usuario_id)) condiciones.set(c.usuario_id, []);
      condiciones.get(c.usuario_id).push({ desde: c.desde, semana: JSON.parse(c.semana), ...(verPagos && { pago_hora: c.pago_hora }) });
    }
    if (verPagos) {
      for (const t of turnos) {
        // Vale el pago de la fecha del turno; lo anterior al primer pago anotado usa ese primero.
        const con = (condiciones.get(t.usuario_id) ?? []).filter((c) => c.pago_hora);
        const hora = (con.findLast((c) => c.desde <= t.entrada) ?? con[0])?.pago_hora;
        const fin = t.salida ?? (t.en_curso ? ahora : t.entrada);
        // El almuerzo no se paga. Una salida olvidada no suma nada.
        const almuerzo = t.almuerzo_inicio && fin > t.entrada ? (t.almuerzo_fin ?? fin) - t.almuerzo_inicio : 0;
        const minutos = Math.floor((fin - t.entrada - almuerzo) / 60_000);
        t.pago = hora ? Math.round((minutos * hora) / 60) : null;
      }
    }
    // Quien ya no trabaja aquí sale solo en las fechas en que sí vino.
    const conTurnos = new Set(turnos.map((t) => t.usuario_id));
    const gente = db.prepare(`SELECT u.id, u.nombre, (u.activo = 1 AND r.dueno = 0 AND r.permisos <> ?) AS activo
      FROM usuarios u LEFT JOIN roles r ON r.id = u.rol_id
      WHERE ? IS NULL OR u.id = ? ORDER BY u.nombre COLLATE NOCASE`).all(SOLO_QR, solo, solo)
      .filter((u) => u.activo || conTurnos.has(u.id)).map((u) => ({ ...u, activo: !!u.activo, condiciones: condiciones.get(u.id) ?? [] }));
    res.json({ ahora, gente, turnos, mio: turnoAbierto.get(req.usuario.id, ahora - TURNO_ABIERTO) ?? null });
  });

  // La hora la pone el servidor: cambiar el reloj del celular no sirve de nada.
  api.post('/asistencia/marcar', (req, res) => {
    const { tipo, codigo, usuario_id = req.usuario.id } = req.body ?? {};
    if (!['entrada', 'almuerzo', 'regreso', 'salida'].includes(tipo)) throw new ErrorUsuario('Solicitud inválida.');
    const ajeno = usuario_id !== req.usuario.id;
    if (ajeno && !req.puede('asistencia.todos')) throw new ErrorUsuario('Tu rol no tiene permiso para esto.', 403);
    const u = colaborador(usuario_id);
    if (!ajeno) revisarQr(codigo); // lo propio siempre se marca desde la tienda
    const ahora = Date.now();
    db.transaction(() => {
      const abierto = turnoAbierto.get(u.id, ahora - TURNO_ABIERTO);
      if (tipo === 'entrada') {
        if (abierto) throw new ErrorUsuario('La entrada ya estaba marcada.', 409);
        db.prepare('INSERT INTO turnos (usuario_id, entrada, anotado_por) VALUES (?, ?, ?)').run(u.id, ahora, ajeno ? req.usuario.id : null);
      } else {
        if (!abierto) throw new ErrorUsuario('Primero hay que marcar la entrada.', 409);
        const enAlmuerzo = abierto.almuerzo_inicio !== null && abierto.almuerzo_fin === null;
        if (tipo === 'almuerzo' && abierto.almuerzo_inicio !== null) throw new ErrorUsuario('El almuerzo de este turno ya estaba marcado.', 409);
        if (tipo === 'regreso' && !enAlmuerzo) throw new ErrorUsuario('No hay un almuerzo abierto para marcar el fin.', 409);
        // Quien se va sin volver del almuerzo lo termina al salir.
        const cambios = { almuerzo: 'almuerzo_inicio = @ahora', regreso: 'almuerzo_fin = @ahora', salida: `salida = @ahora${enAlmuerzo ? ', almuerzo_fin = @ahora' : ''}` }[tipo];
        db.prepare(`UPDATE turnos SET ${cambios}, anotado_por = COALESCE(@por, anotado_por) WHERE id = @id`).run({ ahora, por: ajeno ? req.usuario.id : null, id: abierto.id });
      }
    })();
    res.status(201).json({ ok: true });
  });

  api.put('/asistencia/condiciones/:id', auth.requiere('pagos.gestionar'), (req, res) => {
    const u = colaborador(req.params.id);
    const b = req.body ?? {};
    const desde = entero(b.desde, 1, Date.now(), 'Revisa desde cuándo aplica: no puede ser futuro.');
    const pago = b.pago_hora === null ? null : entero(b.pago_hora, 1, MAX_DINERO, 'Revisa cuánto gana por hora.');
    const minuto = (v) => Number.isInteger(v) && v >= 0 && v < 1440;
    if (!Array.isArray(b.semana) || b.semana.length !== 7
      || !b.semana.every((d) => d === null || (Array.isArray(d) && d.length === 2 && d.every(minuto) && d[0] !== d[1]))) {
      throw new ErrorUsuario('Revisa las horas del turno.');
    }
    db.transaction(() => {
      // Aplica de esa fecha en adelante: reemplaza lo que se hubiera puesto después.
      db.prepare('DELETE FROM condiciones WHERE usuario_id = ? AND desde >= ?').run(u.id, desde);
      db.prepare('INSERT INTO condiciones (usuario_id, desde, pago_hora, semana) VALUES (?, ?, ?, ?)').run(u.id, desde, pago, JSON.stringify(b.semana));
    })();
    res.json({ ok: true });
  });

  api.use('/asistencia/turnos', auth.requiere('asistencia.todos'));
  const leerTurno = (id) => {
    const t = db.prepare('SELECT * FROM turnos WHERE id = ?').get(Number(id) || 0);
    if (!t) throw new ErrorUsuario('Ese turno ya no existe.', 404);
    return t;
  };
  function horario(b, usuario_id, id = 0) {
    const ahora = Date.now();
    const entrada = entero(b?.entrada, 1, ahora, 'Revisa la hora de entrada: no puede ser futura.');
    const salida = b.salida === null ? null : entero(b.salida, 1, ahora, 'Revisa la hora de salida: no puede ser futura.');
    if (salida !== null && salida <= entrada) throw new ErrorUsuario('La salida debe ser después de la entrada.');
    if (salida - entrada > 24 * HORA) throw new ErrorUsuario('Un turno no puede durar más de 24 horas.');
    const opcional = (v, mensaje) => (v == null ? null : entero(v, 1, ahora, mensaje));
    const almuerzo_inicio = opcional(b.almuerzo_inicio, 'Revisa el comienzo del almuerzo: no puede ser futuro.');
    const almuerzo_fin = opcional(b.almuerzo_fin, 'Revisa el fin del almuerzo: no puede ser futuro.');
    if (almuerzo_inicio === null && almuerzo_fin !== null) throw new ErrorUsuario('Falta el comienzo del almuerzo.');
    if (almuerzo_inicio !== null) {
      if (almuerzo_fin === null && salida !== null) throw new ErrorUsuario('Falta el fin del almuerzo.');
      if (almuerzo_fin !== null && almuerzo_fin < almuerzo_inicio) throw new ErrorUsuario('El fin del almuerzo debe ser después del comienzo.');
      if (almuerzo_inicio < entrada || (salida !== null && almuerzo_fin > salida)) throw new ErrorUsuario('El almuerzo debe estar entre la entrada y la salida.');
    }
    // Un turno en curso ocupa hasta ahora; uno sin salida olvidada, solo su hora de entrada.
    const fin = (t) => t.salida ?? (t.entrada > ahora - TURNO_ABIERTO ? ahora + 1 : t.entrada + 1);
    const nuevo = { entrada, salida, almuerzo_inicio, almuerzo_fin };
    const choca = db.prepare('SELECT entrada, salida FROM turnos WHERE usuario_id = ? AND id <> ?').all(usuario_id, id)
      .some((t) => t.entrada < fin(nuevo) && fin(t) > entrada);
    if (choca) throw new ErrorUsuario('Se cruza con otro turno de esta persona.', 409);
    return nuevo;
  }
  api.post('/asistencia/turnos', (req, res) => {
    const u = colaborador(req.body?.usuario_id);
    const t = horario(req.body, u.id);
    db.prepare('INSERT INTO turnos (usuario_id, entrada, salida, almuerzo_inicio, almuerzo_fin, anotado_por) VALUES (?, ?, ?, ?, ?, ?)')
      .run(u.id, t.entrada, t.salida, t.almuerzo_inicio, t.almuerzo_fin, req.usuario.id);
    res.status(201).json({ ok: true });
  });
  // Varios días ya trabajados de una vez: se guardan todos o ninguno.
  api.post('/asistencia/turnos/varios', (req, res) => {
    const u = colaborador(req.body?.usuario_id);
    const lista = req.body.turnos;
    if (!Array.isArray(lista) || !lista.length || lista.length > 31) throw new ErrorUsuario('Marca al menos un día.');
    db.transaction(() => {
      lista.forEach((b, i) => {
        try {
          const t = horario(b, u.id);
          if (t.salida === null) throw new ErrorUsuario('Falta la hora de salida.');
          db.prepare('INSERT INTO turnos (usuario_id, entrada, salida, anotado_por) VALUES (?, ?, ?, ?)').run(u.id, t.entrada, t.salida, req.usuario.id);
        } catch (e) {
          if (e instanceof ErrorUsuario) throw new ErrorUsuario(`Día ${i + 1} de los que marcaste: ${e.message}`, e.estado);
          throw e;
        }
      });
    })();
    res.status(201).json({ ok: true });
  });
  api.put('/asistencia/turnos/:id', (req, res) => {
    const { id, usuario_id, almuerzo_inicio, almuerzo_fin } = leerTurno(req.params.id);
    const t = horario({ almuerzo_inicio, almuerzo_fin, ...req.body }, usuario_id, id); // si no mandan el almuerzo, queda como estaba
    db.prepare('UPDATE turnos SET entrada = ?, salida = ?, almuerzo_inicio = ?, almuerzo_fin = ?, anotado_por = ? WHERE id = ?')
      .run(t.entrada, t.salida, t.almuerzo_inicio, t.almuerzo_fin, req.usuario.id, id);
    res.json({ ok: true });
  });
  api.delete('/asistencia/turnos/:id', (req, res) => {
    db.prepare('DELETE FROM turnos WHERE id = ?').run(leerTurno(req.params.id).id);
    res.json({ ok: true });
  });

  // ---------- socios ----------
  // Cada movimiento se anota tal cual lo escribe el usuario; aquí no se reparte nada, solo se suma.
  const TIPOS_SOCIO = ['aporte', 'retiro', 'gasto', 'ajuste'];
  const socioActivo = (id) => {
    const s = db.prepare('SELECT id, nombre FROM socios WHERE id = ? AND activo = 1').get(Number(id) || 0);
    if (!s) throw new ErrorUsuario('Ese socio no existe.', 404);
    return s;
  };

  function aFavorDeSocio({ socio_id, tipo, monto, fecha, nota, usuario_id, gasto_id = null, inversion_id = null, pago_id = null }) {
    db.prepare(`INSERT INTO movimientos_socio (socio_id, tipo, monto, fecha, nota, creado_por, creado_en, gasto_id, inversion_id, pago_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(socioActivo(socio_id).id, tipo, monto, fecha, nota, usuario_id, Date.now(), gasto_id, inversion_id, pago_id);
  }

  api.get('/socios', auth.requiere('socios.ver'), (req, res) => {
    res.json(db.prepare('SELECT id, nombre FROM socios WHERE activo = 1 ORDER BY nombre COLLATE NOCASE').all());
  });

  api.post('/socios', auth.requiere('socios.gestionar'), (req, res) => {
    const n = corto(req.body?.nombre, 'Escribe el nombre del socio.');
    // Si ya existía y se había dado de baja, se reactiva y conserva su historial.
    const r = db.prepare(`INSERT INTO socios (nombre) VALUES (?)
      ON CONFLICT(nombre) DO UPDATE SET activo = 1 WHERE activo = 0`).run(n);
    if (!r.changes) throw new ErrorUsuario('Ya hay un socio con ese nombre.', 409);
    res.status(201).json(db.prepare('SELECT id, nombre FROM socios WHERE nombre = ?').get(n));
  });

  api.get('/socios/movimientos', auth.requiere('socios.ver'), (req, res) => {
    const antes = Number(req.query.antes) || Number.MAX_SAFE_INTEGER;
    const socio = req.query.socio === undefined ? null : Number(req.query.socio) || 0;
    res.json(db.prepare(`
      SELECT m.id, m.socio_id, s.nombre AS socio, m.tipo, m.monto, m.fecha, m.nota, u.nombre AS creado_por, m.creado_en, m.anulado_en, m.gasto_id, m.inversion_id, m.pago_id
      FROM movimientos_socio m JOIN socios s ON s.id = m.socio_id LEFT JOIN usuarios u ON u.id = m.creado_por
      WHERE m.id < ? AND (? IS NULL OR m.socio_id = ?) ORDER BY m.id DESC LIMIT 50`).all(antes, socio, socio));
  });

  api.post('/socios/movimientos', auth.requiere('socios.gestionar'), (req, res) => {
    const b = req.body ?? {};
    if (!TIPOS_SOCIO.includes(b.tipo)) throw new ErrorUsuario('Solicitud inválida.');
    // El ajuste lleva signo: positivo a favor del socio, negativo en contra.
    const monto = b.tipo === 'ajuste'
      ? entero(b.monto, -MAX_DINERO, MAX_DINERO, 'Revisa el monto.')
      : entero(b.monto, 1, MAX_DINERO, 'Revisa el monto.');
    if (monto === 0) throw new ErrorUsuario('Revisa el monto.');
    const fecha = b.fecha === undefined ? Date.now() : entero(b.fecha, 0, Number.MAX_SAFE_INTEGER, 'Revisa la fecha.');
    if (b.nota != null && typeof b.nota !== 'string') throw new ErrorUsuario('Solicitud inválida.');
    const nota = b.nota?.trim() || null;
    if (nota && nota.length > 500) throw new ErrorUsuario('La nota es muy larga (máximo 500 letras).');
    const s = socioActivo(b.socio_id);
    const clave = b.uuid === undefined ? null : uuid(b.uuid);
    // Si el celular reintenta por mala señal, no se anota dos veces.
    const previo = clave && db.prepare('SELECT id FROM movimientos_socio WHERE uuid = ?').get(clave);
    if (previo) return res.status(201).json({ id: previo.id });
    const id = db.prepare(`INSERT INTO movimientos_socio (socio_id, tipo, monto, fecha, nota, creado_por, creado_en, uuid)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(s.id, b.tipo, monto, fecha, nota, req.usuario.id, Date.now(), clave).lastInsertRowid;
    res.status(201).json({ id });
  });

  // Igual que en el inventario: no se borra, se marca como anulado y el historial queda.
  api.post('/socios/movimientos/:id/anular', auth.requiere('socios.gestionar'), (req, res) => {
    const m = db.prepare('SELECT id, gasto_id, inversion_id, pago_id FROM movimientos_socio WHERE id = ?').get(Number(req.params.id) || 0);
    if (!m) throw new ErrorUsuario('Ese movimiento no existe.', 404);
    if (m.gasto_id || m.inversion_id || m.pago_id) throw new ErrorUsuario(`Anúlalo desde ${m.gasto_id ? 'Gastos' : m.pago_id ? 'Deudas' : 'Tienda'}: así se corrige en los dos lados.`, 409);
    db.prepare('UPDATE movimientos_socio SET anulado_en = ? WHERE id = ? AND anulado_en IS NULL').run(Date.now(), m.id);
    res.json({ ok: true });
  });

  // Saldo neto = aportes - retiros + gastos pagados por él + ajustes (con su signo).
  api.get('/socios/saldos', auth.requiere('socios.ver'), (req, res) => {
    res.json(db.prepare(`
      SELECT s.id, s.nombre,
             COALESCE(SUM(CASE WHEN m.tipo = 'aporte' THEN m.monto END), 0) AS aportes,
             COALESCE(SUM(CASE WHEN m.tipo = 'retiro' THEN m.monto END), 0) AS retiros,
             COALESCE(SUM(CASE WHEN m.tipo = 'gasto' THEN m.monto END), 0) AS gastos,
             COALESCE(SUM(CASE WHEN m.tipo = 'ajuste' AND m.monto > 0 THEN m.monto END), 0) AS ajustes_a_favor,
             COALESCE(SUM(CASE WHEN m.tipo = 'ajuste' AND m.monto < 0 THEN -m.monto END), 0) AS ajustes_en_contra,
             COALESCE(SUM(CASE WHEN m.tipo = 'retiro' THEN -m.monto ELSE m.monto END), 0) AS saldo
      FROM socios s LEFT JOIN movimientos_socio m ON m.socio_id = s.id AND m.anulado_en IS NULL
      WHERE s.activo = 1 GROUP BY s.id ORDER BY s.nombre COLLATE NOCASE`).all());
  });

  // ---------- administración (solo el dueño) ----------
  api.use('/admin', auth.soloDueno);

  api.get('/admin/ventas', (req, res) => {
    const desde = fecha(req.query.desde ?? 0, 'Revisa la fecha inicial.');
    const hasta = fecha(req.query.hasta ?? Number.MAX_SAFE_INTEGER, 'Revisa la fecha final.');
    const rango = "FROM movimientos m WHERE m.tipo = 'venta' AND m.creado_en >= ? AND m.creado_en < ?";
    const total = db.prepare(`SELECT COALESCE(SUM(m.cantidad * m.precio), 0) AS ventas, COALESCE(SUM(m.cantidad * (m.precio - m.costo)), 0) AS ganancia,
      COALESCE(SUM(m.cantidad), 0) AS unidades, COUNT(*) AS cuantas ${rango} AND m.anulado_en IS NULL`).get(desde, hasta);
    const vendedores = db.prepare(`SELECT COALESCE(u.nombre, 'Sin nombre') AS nombre, SUM(m.cantidad * m.precio) AS ventas, SUM(m.cantidad) AS unidades
      FROM movimientos m LEFT JOIN usuarios u ON u.id = m.usuario_id
      WHERE m.tipo = 'venta' AND m.creado_en >= ? AND m.creado_en < ? AND m.anulado_en IS NULL GROUP BY m.usuario_id ORDER BY ventas DESC`).all(desde, hasta);
    const antes = Number(req.query.antes) || Number.MAX_SAFE_INTEGER;
    const lista = db.prepare(`SELECT m.id, m.cantidad, m.precio, m.costo, m.creado_en, m.anulado_en, p.nombre, p.foto, u.nombre AS usuario
      FROM movimientos m JOIN productos p ON p.id = m.producto_id LEFT JOIN usuarios u ON u.id = m.usuario_id
      WHERE m.tipo = 'venta' AND m.creado_en >= ? AND m.creado_en < ? AND m.id < ? ORDER BY m.id DESC LIMIT 50`).all(desde, hasta, antes);
    res.json({ total, vendedores, lista });
  });

  api.get('/admin/inversiones', (req, res) => {
    res.json(db.prepare(`SELECT i.id, i.concepto, i.monto, i.fecha, i.anulado_en, u.nombre AS creado_por, s.nombre AS pagado_por,
        (SELECT a_quien FROM deudas WHERE inversion_id = i.id) AS se_debe_a
      FROM inversiones i LEFT JOIN usuarios u ON u.id = i.creado_por
      LEFT JOIN movimientos_socio m ON m.inversion_id = i.id LEFT JOIN socios s ON s.id = m.socio_id
      ORDER BY i.fecha DESC, i.id DESC`).all());
  });
  api.post('/admin/inversiones', (req, res) => {
    const b = req.body ?? {};
    const clave = uuid(b.uuid);
    const concepto = typeof b.concepto === 'string' ? b.concepto.trim() : '';
    if (!concepto || concepto.length > 120) throw new ErrorUsuario('Escribe en qué se gastó (máximo 120 letras).');
    const monto = entero(b.monto, 1, MAX_DINERO, 'Revisa el monto.');
    const f = entero(b.fecha, 0, Number.MAX_SAFE_INTEGER, 'Revisa la fecha.');
    const acreedor = b.se_debe_a == null ? null : corto(b.se_debe_a, 'Escribe a quién se le debe.');
    if (acreedor && b.socio_id != null) throw new ErrorUsuario('Solicitud inválida.');
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM inversiones WHERE uuid = ?').get(clave)) return;
      const id = db.prepare('INSERT INTO inversiones (uuid, concepto, monto, fecha, creado_por, creado_en) VALUES (?, ?, ?, ?, ?, ?)')
        .run(clave, concepto, monto, f, req.usuario.id, Date.now()).lastInsertRowid;
      if (b.socio_id != null) aFavorDeSocio({ socio_id: b.socio_id, tipo: 'aporte', monto, fecha: f, nota: concepto, usuario_id: req.usuario.id, inversion_id: id });
      if (acreedor) crearDeuda({ clave: randomBytes(16).toString('hex'), a_quien: acreedor, concepto, monto, fecha: f, inversion_id: id, usuario_id: req.usuario.id });
    })();
    res.status(201).json({ ok: true });
  });
  api.post('/admin/inversiones/:id/anular', (req, res) => {
    const id = Number(req.params.id) || 0;
    if (!db.prepare('SELECT 1 FROM inversiones WHERE id = ?').get(id)) throw new ErrorUsuario('Ese costo no existe.', 404);
    db.transaction(() => {
      const d = db.prepare('SELECT id FROM deudas WHERE inversion_id = ? AND anulado_en IS NULL').get(id);
      if (d) anularDeuda(d.id);
      db.prepare('UPDATE inversiones SET anulado_en = ? WHERE id = ? AND anulado_en IS NULL').run(Date.now(), id);
      db.prepare('UPDATE movimientos_socio SET anulado_en = ? WHERE inversion_id = ? AND anulado_en IS NULL').run(Date.now(), id);
    })();
    res.json({ ok: true });
  });

  // ----- deudas y cuentas entre socios -----
  function crearDeuda({ clave, a_quien, concepto, monto, fecha, inversion_id = null, usuario_id }) {
    db.prepare('INSERT INTO deudas (uuid, a_quien, concepto, monto, fecha, inversion_id, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(clave, a_quien, concepto, monto, fecha, inversion_id, usuario_id);
  }
  const pagadoDe = db.prepare('SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE deuda_id = ? AND anulado_en IS NULL').pluck();
  function anularDeuda(id) {
    if (pagadoDe.get(id)) throw new ErrorUsuario('Esa deuda ya tiene pagos. Anula los pagos primero.', 409);
    db.prepare('UPDATE deudas SET anulado_en = ? WHERE id = ? AND anulado_en IS NULL').run(Date.now(), id);
  }

  // A cada socio le toca su parte de lo que costó la tienda, menos lo que la propia tienda ya pagó.
  // Lo que les falta entre todos, menos lo que alguien puso de más, es justo lo que se debe.
  api.get('/admin/cuentas', (req, res) => {
    const deudas = db.prepare(`SELECT d.id, d.a_quien, d.concepto, d.monto, d.fecha, d.inversion_id, d.anulado_en FROM deudas d ORDER BY d.id DESC`).all()
      .map((d) => { const pagado = pagadoDe.get(d.id); return { ...d, pagado, falta: d.anulado_en ? 0 : d.monto - pagado }; });
    const uno = (sql) => db.prepare(sql).pluck().get();
    const costo = uno('SELECT COALESCE(SUM(monto), 0) FROM inversiones WHERE anulado_en IS NULL');
    const otras = uno('SELECT COALESCE(SUM(monto), 0) FROM deudas WHERE anulado_en IS NULL AND inversion_id IS NULL');
    const pagoTienda = uno(`SELECT COALESCE(SUM(monto), 0) FROM inversiones i WHERE anulado_en IS NULL
        AND NOT EXISTS (SELECT 1 FROM movimientos_socio WHERE inversion_id = i.id) AND NOT EXISTS (SELECT 1 FROM deudas WHERE inversion_id = i.id)`)
      + uno('SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE anulado_en IS NULL AND deuda_id IS NOT NULL AND de_socio IS NULL');
    const socios = db.prepare(`SELECT s.id, s.nombre, s.parte, COALESCE(SUM(m.monto), 0) AS puesto
      FROM socios s LEFT JOIN movimientos_socio m ON m.socio_id = s.id AND m.anulado_en IS NULL AND (m.inversion_id IS NOT NULL OR m.pago_id IS NOT NULL)
      WHERE s.activo = 1 GROUP BY s.id ORDER BY s.nombre COLLATE NOCASE`).all();
    const partesListas = socios.length > 0 && socios.every((s) => s.parte !== null) && socios.reduce((n, s) => n + s.parte, 0) === 10_000;
    if (partesListas) {
      const repartir = costo + otras - pagoTienda;
      for (const s of socios) s.toca = Math.floor((repartir * s.parte) / 10_000);
      // Los centavos que sobran al dividir van al de mayor parte.
      socios.reduce((a, s) => (s.parte > a.parte ? s : a)).toca += repartir - socios.reduce((n, s) => n + s.toca, 0);
      for (const s of socios) s.falta = s.toca - s.puesto;
    }
    const pagos = db.prepare(`SELECT p.id, p.monto, p.fecha, p.anulado_en, p.deuda_id, d.a_quien, de.nombre AS de, a.nombre AS a
      FROM pagos p LEFT JOIN deudas d ON d.id = p.deuda_id LEFT JOIN socios de ON de.id = p.de_socio LEFT JOIN socios a ON a.id = p.a_socio
      ORDER BY p.fecha DESC, p.id DESC LIMIT 200`).all();
    res.json({ total: costo + otras, por_pagar: deudas.reduce((n, d) => n + d.falta, 0), pago_tienda: pagoTienda, partes_listas: partesListas, socios, deudas, pagos });
  });

  api.put('/admin/partes', (req, res) => {
    const partes = req.body?.partes;
    if (!Array.isArray(partes)) throw new ErrorUsuario('Solicitud inválida.');
    const activos = db.prepare('SELECT id FROM socios WHERE activo = 1').pluck().all();
    const mapa = new Map(partes.map((p) => [p?.id, entero(p?.parte, 0, 10_000, 'Revisa los porcentajes.')]));
    if (mapa.size !== activos.length || !activos.every((id) => mapa.has(id))) throw new ErrorUsuario('Pon la parte de todos los socios.');
    if ([...mapa.values()].reduce((a, b) => a + b, 0) !== 10_000) throw new ErrorUsuario('Las partes deben sumar 100%.');
    db.transaction(() => { for (const [id, parte] of mapa) db.prepare('UPDATE socios SET parte = ? WHERE id = ?').run(parte, id); })();
    res.json({ ok: true });
  });

  api.post('/admin/deudas', (req, res) => {
    const b = req.body ?? {};
    const clave = uuid(b.uuid);
    const a_quien = corto(b.a_quien, 'Escribe a quién se le debe.');
    const concepto = typeof b.concepto === 'string' ? b.concepto.trim() : '';
    if (concepto.length > 120) throw new ErrorUsuario('La nota puede tener máximo 120 letras.');
    const monto = entero(b.monto, 1, MAX_DINERO, 'Revisa el monto.');
    const f = entero(b.fecha, 0, Number.MAX_SAFE_INTEGER, 'Revisa la fecha.');
    if (!db.prepare('SELECT 1 FROM deudas WHERE uuid = ?').get(clave)) crearDeuda({ clave, a_quien, concepto, monto, fecha: f, usuario_id: req.usuario.id });
    res.status(201).json({ ok: true });
  });
  api.post('/admin/deudas/:id/anular', (req, res) => {
    const d = db.prepare('SELECT id, inversion_id FROM deudas WHERE id = ?').get(Number(req.params.id) || 0);
    if (!d) throw new ErrorUsuario('Esa deuda no existe.', 404);
    if (d.inversion_id) throw new ErrorUsuario('Anúlala desde Tienda: así se corrige en los dos lados.', 409);
    db.transaction(() => anularDeuda(d.id))();
    res.json({ ok: true });
  });

  api.post('/admin/pagos', (req, res) => {
    const b = req.body ?? {};
    const clave = uuid(b.uuid);
    const monto = entero(b.monto, 1, MAX_DINERO, 'Revisa el monto.');
    const f = entero(b.fecha, 0, Number.MAX_SAFE_INTEGER, 'Revisa la fecha.');
    const entreSocios = b.deuda_id == null;
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM pagos WHERE uuid = ?').get(clave)) return;
      const de = b.de_socio == null ? null : socioActivo(b.de_socio);
      const a = entreSocios ? socioActivo(b.a_socio) : null;
      if (entreSocios && (!de || de.id === a.id)) throw new ErrorUsuario('Elige quién paga y quién recibe.');
      const d = entreSocios ? null : db.prepare('SELECT id, a_quien, monto FROM deudas WHERE id = ? AND anulado_en IS NULL').get(Number(b.deuda_id) || 0);
      if (!entreSocios) {
        if (!d) throw new ErrorUsuario('Esa deuda no existe.', 404);
        if (monto > d.monto - pagadoDe.get(d.id)) throw new ErrorUsuario('Es más de lo que se debe.', 409);
      }
      // Si se le debe a otro socio, quien paga toma su lugar: uno sube, el otro baja y el total puesto no cambia.
      const acreedor = d && de ? db.prepare('SELECT id, nombre FROM socios WHERE nombre = ? AND activo = 1').get(d.a_quien) : a;
      if (de && acreedor?.id === de.id) throw new ErrorUsuario('Elige a otra persona: no puede pagarse a sí mismo.');
      const id = db.prepare('INSERT INTO pagos (uuid, deuda_id, de_socio, a_socio, monto, fecha, creado_por) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(clave, d?.id ?? null, de?.id ?? null, a?.id ?? null, monto, f, req.usuario.id).lastInsertRowid;
      const comun = { fecha: f, usuario_id: req.usuario.id, pago_id: id };
      if (acreedor) {
        aFavorDeSocio({ ...comun, socio_id: de.id, tipo: 'ajuste', monto, nota: `Le pagó a ${acreedor.nombre}` });
        aFavorDeSocio({ ...comun, socio_id: acreedor.id, tipo: 'ajuste', monto: -monto, nota: `Le pagó ${de.nombre}` });
      } else if (de) aFavorDeSocio({ ...comun, socio_id: de.id, tipo: 'aporte', monto, nota: `Pago a ${d.a_quien}` });
    })();
    res.status(201).json({ ok: true });
  });
  api.post('/admin/pagos/:id/anular', (req, res) => {
    const id = Number(req.params.id) || 0;
    if (!db.prepare('SELECT 1 FROM pagos WHERE id = ?').get(id)) throw new ErrorUsuario('Ese pago no existe.', 404);
    db.transaction(() => {
      db.prepare('UPDATE pagos SET anulado_en = ? WHERE id = ? AND anulado_en IS NULL').run(Date.now(), id);
      db.prepare('UPDATE movimientos_socio SET anulado_en = ? WHERE pago_id = ? AND anulado_en IS NULL').run(Date.now(), id);
    })();
    res.json({ ok: true });
  });

  const ultimoCierre = db.prepare('SELECT id, hasta FROM cierres WHERE anulado_en IS NULL ORDER BY hasta DESC, id DESC LIMIT 1');
  const vendidoEntre = db.prepare(`SELECT COALESCE(SUM(cantidad * precio), 0) AS ventas, COALESCE(SUM(cantidad), 0) AS unidades
    FROM movimientos WHERE tipo = 'venta' AND anulado_en IS NULL AND creado_en >= ? AND creado_en < ?`);
  // Lo que falta por cerrar. El primero de todos empieza donde diga el celular: el inicio de su día.
  const porCerrar = (inicio) => {
    const hasta = Date.now();
    const desde = ultimoCierre.get()?.hasta ?? Math.min(fecha(inicio ?? 0, 'Solicitud inválida.'), hasta);
    return { desde, hasta, ...vendidoEntre.get(desde, hasta) };
  };
  api.get('/admin/cierres', (req, res) => {
    const lista = db.prepare(`SELECT c.*, u.nombre AS creado_por FROM cierres c LEFT JOIN usuarios u ON u.id = c.creado_por ORDER BY c.id DESC LIMIT 100`).all();
    res.json({ abierto: porCerrar(req.query.inicio), ultimo: ultimoCierre.get()?.id ?? null,
      lista: lista.map(({ uuid: _, ...c }) => ({ ...c, diferencia: c.efectivo - c.fondo + c.salidas + c.tarjeta + c.transferencia - c.ventas })) });
  });
  api.post('/admin/cierres', (req, res) => {
    const b = req.body ?? {};
    const clave = uuid(b.uuid);
    const d = Object.fromEntries([['fondo', 'con cuánto empezó la caja'], ['efectivo', 'el efectivo'], ['tarjeta', 'lo de tarjeta'],
      ['transferencia', 'lo de transferencias'], ['salidas', 'lo que se sacó de la caja']].map(([k, texto]) => [k, dinero(b[k], texto)]));
    const nota = typeof b.nota === 'string' ? b.nota.trim() : '';
    if (nota.length > 300) throw new ErrorUsuario('La nota puede tener máximo 300 letras.');
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM cierres WHERE uuid = ?').get(clave)) return;
      const c = porCerrar(b.inicio);
      // Lo que se cierra es lo que la persona vio en pantalla.
      if (c.desde !== b.desde || c.ventas !== b.ventas) throw new ErrorUsuario('Las ventas cambiaron mientras cerrabas. Revisa el total y vuelve a guardar.', 409);
      db.prepare(`INSERT INTO cierres (uuid, desde, hasta, ventas, unidades, fondo, efectivo, tarjeta, transferencia, salidas, nota, creado_por)
        VALUES (@uuid, @desde, @hasta, @ventas, @unidades, @fondo, @efectivo, @tarjeta, @transferencia, @salidas, @nota, @creado_por)`)
        .run({ ...c, ...d, uuid: clave, nota, creado_por: req.usuario.id });
    })();
    res.status(201).json({ ok: true });
  });
  api.post('/admin/cierres/:id/anular', (req, res) => {
    const c = db.prepare('SELECT id, anulado_en FROM cierres WHERE id = ?').get(Number(req.params.id) || 0);
    if (!c) throw new ErrorUsuario('Ese cierre no existe.', 404);
    if (!c.anulado_en) {
      if (ultimoCierre.get().id !== c.id) throw new ErrorUsuario('Solo se puede anular el último cierre.', 409);
      db.prepare('UPDATE cierres SET anulado_en = ? WHERE id = ?').run(Date.now(), c.id);
    }
    res.json({ ok: true });
  });

  api.use((req, res) => res.status(404).json({ error: 'No existe.' }));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ErrorUsuario) return res.status(err.estado).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La foto pesa demasiado.' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Solicitud inválida.' });
    console.error(err);
    res.status(500).json({ error: 'Algo falló en el servidor. Prueba otra vez.' });
  });
  return app;
}
