import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { abrirDb } from '../server/db.js';
import { crearApp } from '../server/app.js';
import { cifrarClave } from '../server/auth.js';

let base, servidor, db, dir, cookie;
const u = () => randomBytes(16).toString('hex');

async function pedir(metodo, ruta, cuerpo, extra = {}) {
  const foto = Buffer.isBuffer(cuerpo);
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { 'X-Anime-King': '1', 'Content-Type': foto ? 'image/png' : 'application/json', cookie: cookie ?? '', ...extra },
    body: cuerpo === undefined ? undefined : foto ? cuerpo : JSON.stringify(cuerpo),
  });
  const tipo = r.headers.get('content-type') ?? '';
  return { estado: r.status, headers: r.headers, datos: tipo.includes('json') ? await r.json() : null };
}
const crear = async (o = {}) => (await pedir('POST', '/api/productos', { uuid: u(), nombre: 'Figura', costo: 1000, precio: 2500, cantidad: 5, ...o })).datos;
const mover = (producto_id, tipo, cantidad, monto, uuid = u()) => pedir('POST', '/api/movimientos', { uuid, producto_id, tipo, cantidad, monto });
const ver = async (id) => (await pedir('GET', '/api/productos')).datos.find((p) => p.id === id);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-'));
  db = abrirDb(dir);
  db.prepare('INSERT INTO usuarios (nombre, clave, rol_id) VALUES (?, ?, 1)').run('ron', await cifrarClave('clave-de-prueba'));
  servidor = crearApp({ db, dirDatos: dir, seguro: false }).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => { servidor.closeAllConnections(); servidor.close(); db.close(); fs.rmSync(dir, { recursive: true }); });

test('sin sesión no se ve nada', async () => {
  for (const ruta of ['/api/productos', '/api/movimientos', '/api/resumen', '/fotos/x.webp']) {
    assert.equal((await pedir('GET', ruta)).estado, 401, ruta);
  }
});

test('entrar: clave mala, sin encabezado y clave buena', async () => {
  assert.equal((await pedir('POST', '/api/entrar', { usuario: 'ron', clave: 'no' })).estado, 401);
  assert.equal((await pedir('POST', '/api/entrar', { usuario: 'ron', clave: 'clave-de-prueba' }, { 'X-Anime-King': '' })).estado, 403);
  const r = await pedir('POST', '/api/entrar', { usuario: 'Ron', clave: 'clave-de-prueba' });
  assert.equal(r.estado, 200);
  const c = r.headers.get('set-cookie');
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/);
  cookie = c.split(';')[0];
});

test('se bloquea tras 5 intentos fallidos', async () => {
  const estados = [];
  for (let i = 0; i < 6; i++) estados.push((await pedir('POST', '/api/entrar', { usuario: 'otro', clave: 'x' })).estado);
  assert.deepEqual(estados, [401, 401, 401, 401, 401, 429]);
});

test('vender baja existencias, no permite de más y no duplica reintentos', async () => {
  const p = await crear();
  assert.equal(p.stock, 5);
  assert.equal((await mover(p.id, 'venta', 6, 2500)).estado, 409);
  const id = u();
  const a = await mover(p.id, 'venta', 2, 2500, id);
  const b = await mover(p.id, 'venta', 2, 2500, id);
  assert.equal(a.datos.id, b.datos.id);
  assert.equal((await ver(p.id)).stock, 3);
  for (const c of [0, -1, 1.5, '2', null]) assert.equal((await mover(p.id, 'venta', c, 2500)).estado, 400);
  assert.equal((await mover(p.id, 'venta', 1, -5)).estado, 400);
});

test('costo promedio y anulaciones', async () => {
  const p = await crear();
  const e = await mover(p.id, 'entrada', 5, 2000);
  assert.deepEqual([e.datos.producto.stock, e.datos.producto.costo], [10, 1500]);
  const v = await mover(p.id, 'venta', 1, 2500);
  assert.equal((await pedir('POST', `/api/movimientos/${e.datos.id}/anular`)).estado, 409);
  await pedir('POST', `/api/movimientos/${v.datos.id}/anular`);
  await pedir('POST', `/api/movimientos/${v.datos.id}/anular`);
  assert.equal((await ver(p.id)).stock, 10);
  assert.equal((await pedir('POST', `/api/movimientos/${e.datos.id}/anular`)).estado, 200);
  const f = await ver(p.id);
  assert.deepEqual([f.stock, f.costo], [5, 1000]);
});

test('la ganancia resta costo y pérdidas, e ignora lo anulado', async () => {
  const desde = Date.now();
  const p = await crear();
  await mover(p.id, 'venta', 2, 2500);
  await mover(p.id, 'venta', 1, 2000);
  await mover(p.id, 'perdida', 1);
  const x = await mover(p.id, 'venta', 1, 9900);
  await pedir('POST', `/api/movimientos/${x.datos.id}/anular`);
  await pedir('PUT', `/api/productos/${p.id}`, { nombre: 'Figura', costo: 1, precio: 1 }); // no cambia el pasado
  const { periodo, dias } = (await pedir('GET', `/api/resumen?desde=${desde}&dias=0,${desde},${Date.now() + 1000}`)).datos;
  assert.deepEqual(dias[1], { ventas: 7000, ganancia: 3000, perdidas: 1000, unidades: 3 });
  assert.equal((await pedir('GET', '/api/resumen?dias=1,x')).estado, 400);
  assert.deepEqual(periodo, { ventas: 7000, costo: 3000, perdidas: 1000, unidades: 3, ganancia: 3000, gastos: 0, ganancia_neta: 3000 });
});

test('gastos generales: se anotan, se filtran, se anulan sin borrarse y bajan la ganancia neta', async () => {
  const desde = Date.now();
  const gasto = (o = {}) => pedir('POST', '/api/gastos', { uuid: u(), categoria: 'alquiler', monto: 50000, nota: 'Local', ...o });
  const id = u();
  const a = await gasto({ uuid: id });
  assert.equal(a.estado, 201);
  assert.deepEqual([a.datos.categoria, a.datos.monto, a.datos.nota, a.datos.creado_por, a.datos.anulado], ['alquiler', 50000, 'Local', 'ron', false]);
  assert.equal((await gasto({ uuid: id })).datos.id, a.datos.id); // reintento no duplica
  const envio = (await gasto({ categoria: 'envios', monto: 1500, nota: undefined })).datos;
  const viejo = (await gasto({ categoria: 'servicios', monto: 900, fecha: desde - 86_400_000 })).datos;
  for (const malo of [{ categoria: 'comida' }, { monto: 0 }, { monto: 1.5 }, { monto: '100' }, { fecha: 'ayer' }, { nota: 'x'.repeat(301) }, { uuid: 'x' }]) {
    assert.equal((await gasto(malo)).estado, 400, JSON.stringify(malo).slice(0, 40));
  }

  const lista = async (q = '') => (await pedir('GET', `/api/gastos${q}`)).datos.map((g) => g.id);
  assert.deepEqual(await lista(`?desde=${desde}`), [envio.id, a.datos.id]);
  assert.deepEqual(await lista(`?desde=${desde}&categoria=envios`), [envio.id]);
  assert.deepEqual(await lista(`?hasta=${desde}`), [viejo.id]);
  assert.equal((await pedir('GET', '/api/gastos?categoria=comida')).estado, 400);
  assert.equal((await pedir('GET', '/api/gastos?desde=x')).estado, 400);

  const p = await crear();
  await mover(p.id, 'venta', 2, 50000); // ganancia 2 * (50000 - 1000)
  const resumen = async () => (await pedir('GET', `/api/resumen?desde=${desde}`)).datos.periodo;
  assert.deepEqual([(await resumen()).gastos, (await resumen()).ganancia_neta], [51500, 98000 - 51500]);

  assert.equal((await pedir('POST', `/api/gastos/${envio.id}/anular`)).estado, 200);
  assert.equal((await pedir('POST', `/api/gastos/${envio.id}/anular`)).estado, 200);
  assert.equal((await pedir('POST', '/api/gastos/999999/anular')).estado, 404);
  const anulado = (await pedir('GET', `/api/gastos?categoria=envios&desde=${desde}`)).datos[0];
  assert.equal(anulado.anulado, true);
  assert.ok(anulado.anulado_en);
  assert.deepEqual([(await resumen()).gastos, (await resumen()).ganancia_neta], [50000, 48000]);
});

test('gastos: ver y gestionar son permisos aparte', async () => {
  const dueno = cookie;
  await pedir('POST', '/api/roles', { nombre: 'Contable', permisos: ['gastos.ver'] });
  const rol = (await pedir('GET', '/api/roles')).datos.roles.find((r) => r.nombre === 'Contable');
  await pedir('POST', '/api/usuarios', { nombre: 'eva', clave: 'eva-de-prueba', rol_id: rol.id });
  const eva = (await pedir('POST', '/api/entrar', { usuario: 'eva', clave: 'eva-de-prueba' }, { cookie: '' })).headers.get('set-cookie').split(';')[0];
  const nuevo = () => pedir('POST', '/api/gastos', { uuid: u(), categoria: 'otro', monto: 100 });
  const g = (await nuevo()).datos;
  try {
    cookie = eva;
    assert.equal((await pedir('GET', '/api/gastos')).estado, 200);
    assert.equal((await nuevo()).estado, 403);
    assert.equal((await pedir('POST', `/api/gastos/${g.id}/anular`)).estado, 403);
    cookie = dueno;
    // gestionar incluye ver
    await pedir('PUT', `/api/roles/${rol.id}`, { nombre: 'Contable', permisos: ['gastos.gestionar'] });
    assert.deepEqual((await pedir('GET', '/api/roles')).datos.roles.find((r) => r.id === rol.id).permisos, ['gastos.ver', 'gastos.gestionar']);
    cookie = eva;
    assert.equal((await nuevo()).estado, 201);
    assert.equal((await pedir('POST', `/api/gastos/${g.id}/anular`)).estado, 200);
    cookie = dueno;
    await pedir('PUT', `/api/roles/${rol.id}`, { nombre: 'Contable', permisos: [] });
    cookie = eva;
    assert.equal((await pedir('GET', '/api/gastos')).estado, 403);
    assert.equal((await pedir('GET', '/api/resumen')).estado, 403);
  } finally {
    cookie = dueno;
  }
});

test('fotos: acepta imágenes reales, rechaza lo demás y borra la anterior', async () => {
  const p = await crear();
  const png = await sharp({ create: { width: 60, height: 40, channels: 3, background: 'red' } }).png().toBuffer();
  const uno = (await pedir('PUT', `/api/productos/${p.id}/foto`, png)).datos.foto;
  const dos = (await pedir('PUT', `/api/productos/${p.id}/foto`, png)).datos.foto;
  assert.equal((await pedir('GET', `/fotos/${dos}-m.webp`)).headers.get('content-type'), 'image/webp');
  assert.ok(!fs.existsSync(path.join(dir, 'fotos', `${uno}.webp`)));
  for (const malo of ['<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>', '<script>']) {
    assert.equal((await pedir('PUT', `/api/productos/${p.id}/foto`, Buffer.from(malo))).estado, 400);
  }
});

test('el empleado trabaja, pero no ve ganancias ni toca lo ajeno', async () => {
  const dueno = cookie;
  const entrar = async () => {
    const r = await pedir('POST', '/api/entrar', { usuario: 'ana', clave: 'ana-de-prueba' });
    cookie = r.headers.get('set-cookie')?.split(';')[0];
    return r;
  };
  const nuevo = (nombre, clave) => pedir('POST', '/api/usuarios', { nombre, clave, rol_id: 2 });
  assert.equal((await nuevo('ana', 'corta')).estado, 400);
  assert.equal((await nuevo('ana', 'ana-de-prueba')).estado, 201);
  assert.equal((await nuevo('Ana', 'ana-de-prueba')).estado, 409);
  assert.equal((await nuevo('ron', 'ana-de-prueba')).estado, 409);
  const ajeno = await mover((await crear()).id, 'venta', 1, 2500);

  assert.equal((await entrar()).datos.rol, 'Empleado');
  const p = await crear({ nombre: 'De Ana' });
  const v = await mover(p.id, 'venta', 1, 2500);
  assert.equal(v.estado, 201);
  for (const [m, r] of [['GET', '/api/resumen'], ['GET', '/api/usuarios'], ['POST', '/api/usuarios'], ['GET', '/api/roles'], ['PUT', '/api/roles/2'], ['DELETE', `/api/productos/${p.id}`]]) {
    assert.equal((await pedir(m, r)).estado, 403, r);
  }
  assert.equal((await pedir('POST', `/api/movimientos/${ajeno.datos.id}/anular`)).estado, 404);
  assert.ok((await pedir('GET', '/api/movimientos')).datos.every((m) => m.usuario === 'ana'));
  assert.equal((await pedir('POST', `/api/movimientos/${v.datos.id}/anular`)).estado, 200);

  const deAna = cookie;
  cookie = dueno;
  const { id } = (await pedir('GET', '/api/usuarios')).datos.find((x) => x.nombre === 'ana');
  await pedir('DELETE', `/api/usuarios/${id}`);
  cookie = deAna;
  assert.equal((await pedir('GET', '/api/productos')).estado, 401);
  assert.equal((await entrar()).estado, 401);
  cookie = dueno;
});

test('cada permiso abre solo lo suyo y los cambios aplican de inmediato', async () => {
  const dueno = cookie;
  const como = async (c, f) => { cookie = c; try { return await f(); } finally { cookie = dueno; } };
  assert.equal((await pedir('POST', '/api/roles', { nombre: 'Caja', permisos: ['inventado'] })).estado, 400);
  assert.equal((await pedir('POST', '/api/roles', { nombre: 'Caja', permisos: [] })).estado, 201);
  assert.equal((await pedir('POST', '/api/roles', { nombre: 'caja', permisos: [] })).estado, 409);
  const roles = async () => (await pedir('GET', '/api/roles')).datos.roles;
  const caja = (await roles()).find((r) => r.nombre === 'Caja');
  await pedir('POST', '/api/usuarios', { nombre: 'leo', clave: 'leo-de-prueba', rol_id: caja.id });
  const leo = (await pedir('POST', '/api/entrar', { usuario: 'leo', clave: 'leo-de-prueba' }, { cookie: '' })).headers.get('set-cookie').split(';')[0];
  const dar = (...permisos) => pedir('PUT', `/api/roles/${caja.id}`, { nombre: 'Caja', permisos });
  const p = await crear();
  const png = await sharp({ create: { width: 9, height: 9, channels: 3, background: 'red' } }).png().toBuffer();

  const acciones = {
    'ventas.crear': () => mover(p.id, 'venta', 1, 2500),
    'entradas.crear': () => mover(p.id, 'entrada', 1, 99900),
    'perdidas.crear': () => mover(p.id, 'perdida', 1),
    'productos.crear': () => pedir('POST', '/api/productos', { uuid: u(), nombre: 'De Leo', costo: 1, precio: 2, cantidad: 1 }),
    'productos.editar': () => pedir('PUT', `/api/productos/${p.id}`, { nombre: 'Figura', costo: 5, precio: 2500 }),
    'ganancias.ver': () => pedir('GET', '/api/resumen'),
    'movimientos.anular': () => pedir('POST', '/api/movimientos/999999/anular'),
    'productos.eliminar': () => pedir('DELETE', '/api/productos/999999'),
  };
  for (const permiso of Object.keys(acciones)) {
    await dar(permiso);
    for (const [otro, accion] of Object.entries(acciones)) {
      const incluido = permiso === 'productos.eliminar' && otro === 'productos.editar';
      const { estado } = await como(leo, accion);
      assert.equal(estado !== 403, otro === permiso || incluido, `${otro} con ${permiso}: ${estado}`);
    }
  }
  // Sin ver costos: no los recibe y tampoco puede cambiarlos.
  assert.equal((await ver(p.id)).costo, 1000);
  await dar('ventas.crear', 'entradas.crear', 'movimientos.todos');
  await como(leo, async () => {
    assert.equal((await ver(p.id)).costo, null);
    assert.equal((await mover(p.id, 'entrada', 1, 5)).datos.producto.costo, null);
    assert.ok((await pedir('GET', '/api/movimientos')).datos.every((m) => m.costo === null));
    assert.equal((await pedir('PUT', `/api/productos/${p.id}/foto`, png)).estado, 403);
  });

  // Protecciones del dueño y de los roles en uso.
  const yo = (await pedir('GET', '/api/yo')).datos;
  assert.equal((await pedir('PUT', '/api/roles/1', { nombre: 'x', permisos: [] })).estado, 409);
  assert.equal((await pedir('DELETE', `/api/roles/${caja.id}`)).estado, 409);
  assert.equal((await pedir('PUT', `/api/usuarios/${yo.id}`, { rol_id: 2 })).estado, 409);
  assert.equal((await pedir('DELETE', `/api/usuarios/${yo.id}`)).estado, 409);
  const { id } = (await pedir('GET', '/api/usuarios')).datos.find((x) => x.nombre === 'leo');
  assert.equal((await pedir('PUT', `/api/usuarios/${id}`, { rol_id: 2 })).estado, 200);
  assert.equal((await como(leo, () => pedir('GET', '/api/yo'))).datos.rol, 'Empleado');
  assert.equal((await pedir('DELETE', `/api/roles/${caja.id}`)).estado, 200);
});

test('una base de la versión anterior se convierte sin perder usuarios, sesiones ni historial', () => {
  const vieja = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-'));
  const d = abrirDb(vieja);
  d.pragma('foreign_keys = OFF');
  d.exec(`DROP TABLE usuarios; DROP TABLE roles; PRAGMA user_version = 0;
    CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nombre TEXT NOT NULL UNIQUE COLLATE NOCASE, clave TEXT NOT NULL,
      rol TEXT NOT NULL CHECK (rol IN ('dueño', 'empleado')), activo INTEGER NOT NULL DEFAULT 1) STRICT;
    INSERT INTO usuarios VALUES (4, 'ron', 'x:y', 'dueño', 1), (7, 'ana', 'z:w', 'empleado', 0);
    INSERT INTO sesiones VALUES ('t', 4, 99);
    INSERT INTO productos (id, uuid, nombre, costo, precio, stock, creado_en) VALUES (1, 'a', 'P', 1, 2, 3, 4);
    INSERT INTO movimientos VALUES (1, 'b', 1, 7, 'venta', 1, 2, 1, 1, 1, 5, NULL);`);
  d.close();
  const n = abrirDb(vieja);
  assert.deepEqual(n.prepare('SELECT id, nombre, clave, rol_id, activo FROM usuarios ORDER BY id').raw().all(), [[4, 'ron', 'x:y', 1, 1], [7, 'ana', 'z:w', 2, 0]]);
  assert.equal(n.prepare('SELECT usuario_id FROM movimientos').pluck().get(), 7);
  assert.equal(n.prepare('SELECT usuario_id FROM sesiones').pluck().get(), 4);
  assert.deepEqual(n.pragma('foreign_key_check'), []);
  assert.equal(fs.readdirSync(path.join(vieja, 'respaldos')).length, 1);
  n.close();
  fs.rmSync(vieja, { recursive: true });
});

test('eliminar conserva el historial; salir cierra la sesión', async () => {
  const p = await crear({ nombre: 'Para borrar' });
  await pedir('DELETE', `/api/productos/${p.id}`);
  assert.equal(await ver(p.id), undefined);
  assert.ok((await pedir('GET', '/api/movimientos')).datos.some((m) => m.nombre === 'Para borrar'));
  await pedir('POST', '/api/salir');
  assert.equal((await pedir('GET', '/api/yo')).estado, 401);
});
