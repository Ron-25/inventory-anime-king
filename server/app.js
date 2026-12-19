import express from 'express';
import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cifrarClave, crearAuth } from './auth.js';
import { PERMISOS, TODOS, limpiarPermisos } from './permisos.js';

const PUBLICO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');
const MAX_DINERO = 1e10; // centavos
const MAX_CANTIDAD = 100_000;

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
    res.json({ dias, periodo: { ...periodo, ganancia: periodo.ventas - periodo.costo - periodo.perdidas }, inventario, mejores });
  });

  // ---------- socios ----------
  // Cada movimiento se anota tal cual lo escribe el usuario; aquí no se reparte nada, solo se suma.
  const TIPOS_SOCIO = ['aporte', 'retiro', 'gasto', 'ajuste'];
  const socioActivo = (id) => {
    const s = db.prepare('SELECT id, nombre FROM socios WHERE id = ? AND activo = 1').get(Number(id) || 0);
    if (!s) throw new ErrorUsuario('Ese socio no existe.', 404);
    return s;
  };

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
      SELECT m.id, m.socio_id, s.nombre AS socio, m.tipo, m.monto, m.fecha, m.nota, u.nombre AS creado_por, m.creado_en, m.anulado_en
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
    const id = db.prepare(`INSERT INTO movimientos_socio (socio_id, tipo, monto, fecha, nota, creado_por, creado_en)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(s.id, b.tipo, monto, fecha, nota, req.usuario.id, Date.now()).lastInsertRowid;
    res.status(201).json({ id });
  });

  // Igual que en el inventario: no se borra, se marca como anulado y el historial queda.
  api.post('/socios/movimientos/:id/anular', auth.requiere('socios.gestionar'), (req, res) => {
    const m = db.prepare('SELECT id FROM movimientos_socio WHERE id = ?').get(Number(req.params.id) || 0);
    if (!m) throw new ErrorUsuario('Ese movimiento no existe.', 404);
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
