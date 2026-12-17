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
  db.prepare('INSERT INTO usuarios (nombre, clave, rol) VALUES (?, ?, ?)').run('ron', await cifrarClave('clave-de-prueba'), 'dueño');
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
  assert.deepEqual(periodo, { ventas: 7000, costo: 3000, perdidas: 1000, unidades: 3, ganancia: 3000 });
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
  assert.equal((await pedir('POST', '/api/equipo', { nombre: 'ana', clave: 'corta' })).estado, 400);
  assert.equal((await pedir('POST', '/api/equipo', { nombre: 'ana', clave: 'ana-de-prueba' })).estado, 201);
  assert.equal((await pedir('POST', '/api/equipo', { nombre: 'Ana', clave: 'ana-de-prueba' })).estado, 409);
  assert.equal((await pedir('POST', '/api/equipo', { nombre: 'ron', clave: 'ana-de-prueba' })).estado, 409);
  const ajeno = await mover((await crear()).id, 'venta', 1, 2500);

  assert.equal((await entrar()).datos.rol, 'empleado');
  const p = await crear({ nombre: 'De Ana' });
  const v = await mover(p.id, 'venta', 1, 2500);
  assert.equal(v.estado, 201);
  for (const [m, r] of [['GET', '/api/resumen'], ['GET', '/api/equipo'], ['POST', '/api/equipo'], ['DELETE', `/api/productos/${p.id}`]]) {
    assert.equal((await pedir(m, r)).estado, 403, r);
  }
  assert.equal((await pedir('POST', `/api/movimientos/${ajeno.datos.id}/anular`)).estado, 404);
  assert.ok((await pedir('GET', '/api/movimientos')).datos.every((m) => m.usuario === 'ana'));
  assert.equal((await pedir('POST', `/api/movimientos/${v.datos.id}/anular`)).estado, 200);

  const deAna = cookie;
  cookie = dueno;
  const { id } = (await pedir('GET', '/api/equipo')).datos[0];
  await pedir('DELETE', `/api/equipo/${id}`);
  cookie = deAna;
  assert.equal((await pedir('GET', '/api/productos')).estado, 401);
  assert.equal((await entrar()).estado, 401);
  cookie = dueno;
});

test('eliminar conserva el historial; salir cierra la sesión', async () => {
  const p = await crear({ nombre: 'Para borrar' });
  await pedir('DELETE', `/api/productos/${p.id}`);
  assert.equal(await ver(p.id), undefined);
  assert.ok((await pedir('GET', '/api/movimientos')).datos.some((m) => m.nombre === 'Para borrar'));
  await pedir('POST', '/api/salir');
  assert.equal((await pedir('GET', '/api/yo')).estado, 401);
});
