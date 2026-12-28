import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { abrirDb } from '../server/db.js';
import { crearApp } from '../server/app.js';
import { cifrarClave } from '../server/auth.js';

let base, servidor, db, dir, cookie, dueno, producto;
const u = () => randomBytes(16).toString('hex');
async function pedir(metodo, ruta, cuerpo) {
  const r = await fetch(base + ruta, { method: metodo, headers: { 'X-Anime-King': '1', 'Content-Type': 'application/json', cookie: cookie ?? '' }, body: cuerpo && JSON.stringify(cuerpo) });
  const tipo = r.headers.get('content-type') ?? '';
  return { estado: r.status, galleta: r.headers.get('set-cookie')?.split(';')[0], datos: tipo.includes('json') ? await r.json() : await r.text() };
}
const vender = (cantidad, monto = 2500) => pedir('POST', '/api/movimientos', { uuid: u(), producto_id: producto, tipo: 'venta', cantidad, monto });
const saldo = async (id) => (await pedir('GET', '/api/socios/saldos')).datos.find((s) => s.id === id);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-admin-'));
  db = abrirDb(dir);
  const clave = await cifrarClave('clave-de-prueba');
  db.prepare('INSERT INTO usuarios (nombre, clave, rol_id) VALUES (?, ?, 1), (?, ?, 2)').run('ron', clave, 'ana', clave);
  servidor = crearApp({ db, dirDatos: dir, seguro: false }).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
  cookie = dueno = (await pedir('POST', '/api/entrar', { usuario: 'ron', clave: 'clave-de-prueba' })).galleta;
  producto = (await pedir('POST', '/api/productos', { uuid: u(), nombre: 'Figura', costo: 1000, precio: 2500, cantidad: 100 })).datos.id;
});
after(() => { servidor.closeAllConnections(); servidor.close(); db.close(); fs.rmSync(dir, { recursive: true }); });

test('/admin abre la página, pero los datos son solo del dueño', async () => {
  const p = await pedir('GET', '/admin');
  assert.equal(p.estado, 200);
  assert.match(p.datos, /<div id="app">/);
  const rutas = [['GET', 'ventas'], ['GET', 'inversiones'], ['POST', 'inversiones'], ['GET', 'cierres'], ['POST', 'cierres'], ['POST', 'cierres/1/anular'], ['POST', 'inversiones/1/anular'],
    ['GET', 'cuentas'], ['PUT', 'partes'], ['POST', 'deudas'], ['POST', 'deudas/1/anular'], ['POST', 'pagos'], ['POST', 'pagos/1/anular']];
  cookie = '';
  for (const [m, r] of rutas) assert.equal((await pedir(m, `/api/admin/${r}`)).estado, 401, r);
  cookie = (await pedir('POST', '/api/entrar', { usuario: 'ana', clave: 'clave-de-prueba' })).galleta;
  for (const [m, r] of rutas) assert.equal((await pedir(m, `/api/admin/${r}`)).estado, 403, r);
  cookie = dueno;
});

test('lo que paga un socio suma a lo que puso, y anularlo lo quita de los dos lados', async () => {
  const s = (await pedir('POST', '/api/socios', { nombre: 'Kenji' })).datos;
  const id = u();
  const costo = { uuid: id, concepto: 'Letrero', monto: 50000, fecha: Date.now(), socio_id: s.id };
  for (let i = 0; i < 2; i++) assert.equal((await pedir('POST', '/api/admin/inversiones', costo)).estado, 201); // el reintento no duplica
  await pedir('POST', '/api/admin/inversiones', { ...costo, uuid: u(), concepto: 'Vitrina', monto: 7000, socio_id: undefined });
  for (const malo of [{ concepto: ' ' }, { monto: 0 }, { fecha: 'ayer' }, { uuid: 'x' }]) {
    assert.equal((await pedir('POST', '/api/admin/inversiones', { ...costo, uuid: u(), ...malo })).estado, 400);
  }
  assert.equal((await pedir('POST', '/api/admin/inversiones', { ...costo, uuid: u(), socio_id: 999 })).estado, 404);
  const inversiones = (await pedir('GET', '/api/admin/inversiones')).datos;
  assert.deepEqual(inversiones.map((i) => [i.concepto, i.pagado_por]).sort(), [['Letrero', 'Kenji'], ['Vitrina', null]]);

  const gasto = (await pedir('POST', '/api/gastos', { uuid: u(), categoria: 'envios', monto: 900, socio_id: s.id })).datos;
  assert.equal(gasto.pagado_por, 'Kenji');
  let x = await saldo(s.id);
  assert.deepEqual([x.aportes, x.gastos, x.saldo], [50000, 900, 50900]);
  const m = (await pedir('GET', '/api/socios/movimientos')).datos;
  for (const y of m) assert.equal((await pedir('POST', `/api/socios/movimientos/${y.id}/anular`)).estado, 409);
  await pedir('POST', `/api/gastos/${gasto.id}/anular`);
  await pedir('POST', `/api/admin/inversiones/${inversiones.find((i) => i.concepto === 'Letrero').id}/anular`);
  x = await saldo(s.id);
  assert.deepEqual([x.aportes, x.gastos, x.saldo], [0, 0, 0]);

  const uno = u();
  for (let i = 0; i < 2; i++) await pedir('POST', '/api/socios/movimientos', { uuid: uno, socio_id: s.id, tipo: 'aporte', monto: 300 });
  assert.equal((await saldo(s.id)).saldo, 300);
});

test('deudas: lo que falta a los socios es siempre lo que se debe', async () => {
  // Limpia lo de la prueba anterior para empezar de cero.
  for (const i of (await pedir('GET', '/api/admin/inversiones')).datos) await pedir('POST', `/api/admin/inversiones/${i.id}/anular`);
  db.prepare('UPDATE socios SET activo = 0').run();
  const f = Date.now();
  const socios = [];
  for (const nombre of ['Ana', 'Beto', 'Caro']) socios.push((await pedir('POST', '/api/socios', { nombre })).datos.id);
  const cuentas = async () => {
    const x = (await pedir('GET', '/api/admin/cuentas')).datos;
    if (x.partes_listas) assert.equal(x.socios.reduce((n, s) => n + s.falta, 0), x.por_pagar);
    return x;
  };
  const faltan = async () => (await cuentas()).socios.map((s) => s.falta);
  const costo = (o) => pedir('POST', '/api/admin/inversiones', { uuid: u(), concepto: 'Tienda', fecha: f, ...o });
  const pagar = (o) => pedir('POST', '/api/admin/pagos', { uuid: u(), fecha: f, ...o });
  const partes = (...p) => pedir('PUT', '/api/admin/partes', { partes: p.map((parte, i) => ({ id: socios[i], parte })) });

  // 25,000: dos pusieron 5,000 cada uno y 15,000 se deben.
  await costo({ monto: 500000, socio_id: socios[0] });
  await costo({ monto: 500000, socio_id: socios[1] });
  assert.equal((await costo({ monto: 1500000, se_debe_a: ' ' })).estado, 400);
  assert.equal((await costo({ monto: 1500000, se_debe_a: 'Vendedor' })).estado, 201);
  assert.equal((await cuentas()).partes_listas, false);
  for (const malas of [[5000, 5000], [5000, 4000, 500], [11000, -1000, 0]]) assert.equal((await partes(...malas)).estado, 400);
  assert.equal((await partes(5000, 3000, 2000)).estado, 200);
  let x = await cuentas();
  assert.deepEqual([x.total, x.por_pagar], [2500000, 1500000]);
  assert.deepEqual(await faltan(), [750000, 250000, 500000]);

  // Paga un socio, paga la tienda y no se puede pagar de más.
  const deuda = x.deudas[0].id;
  const id = u();
  for (let i = 0; i < 2; i++) assert.equal((await pagar({ uuid: id, deuda_id: deuda, monto: 600000, de_socio: socios[2] })).estado, 201);
  assert.deepEqual(await faltan(), [750000, 250000, -100000]);
  await pagar({ deuda_id: deuda, monto: 100000 });
  assert.deepEqual(await faltan(), [700000, 220000, -120000]);
  assert.equal((await pagar({ deuda_id: deuda, monto: 800001 })).estado, 409);
  assert.equal((await pagar({ deuda_id: 999, monto: 1 })).estado, 404);

  // De un socio a otro: baja uno y sube el otro, lo que se debe afuera no cambia.
  assert.equal((await pagar({ de_socio: socios[0], a_socio: socios[0], monto: 5 })).estado, 400);
  assert.equal((await pagar({ a_socio: socios[0], monto: 5 })).estado, 400);
  await pagar({ de_socio: socios[1], a_socio: socios[2], monto: 120000 });
  assert.deepEqual(await faltan(), [700000, 100000, 0]);

  // Lo que se le debe al socio que salió también se reparte.
  await pedir('POST', '/api/admin/deudas', { uuid: u(), a_quien: 'Socio 4', monto: 300001, fecha: f });
  x = await cuentas();
  assert.equal(x.por_pagar, 1100001);
  assert.equal(x.socios[0].falta, 700000 + 150001);

  // Nada con pagos se anula sin anular los pagos; al anularlos todo vuelve.
  const conDeuda = (await pedir('GET', '/api/admin/inversiones')).datos.find((i) => i.se_debe_a === 'Vendedor' && !i.anulado_en);
  assert.equal((await pedir('POST', `/api/admin/inversiones/${conDeuda.id}/anular`)).estado, 409);
  assert.equal((await pedir('POST', `/api/admin/deudas/${deuda}/anular`)).estado, 409);
  const m = (await pedir('GET', '/api/socios/movimientos')).datos.find((y) => y.pago_id);
  assert.equal((await pedir('POST', `/api/socios/movimientos/${m.id}/anular`)).estado, 409);
  assert.equal((await pedir('POST', `/api/admin/deudas/${x.deudas[0].id}/anular`)).estado, 200);
  for (const p of x.pagos) assert.equal((await pedir('POST', `/api/admin/pagos/${p.id}/anular`)).estado, 200);
  assert.deepEqual(await faltan(), [750000, 250000, 500000]);
  assert.equal((await pedir('POST', `/api/admin/inversiones/${conDeuda.id}/anular`)).estado, 200);
  assert.equal((await cuentas()).por_pagar, 0);

  await partes(3333, 3333, 3334); // los centavos no se pierden
  await cuentas();
});

test('pagarle a un socio lo que puso no aumenta lo puesto entre todos', async () => {
  const id = {};
  for (const nombre of ['David', 'Nathan']) {
    id[nombre] = (await pedir('POST', '/api/socios', { nombre })).datos.id;
    await pedir('POST', '/api/socios/movimientos', { uuid: u(), socio_id: id[nombre], tipo: 'aporte', monto: 500000, fecha: Date.now(), nota: 'Inicio' });
  }
  await pedir('POST', '/api/admin/deudas', { uuid: u(), a_quien: 'nathan', concepto: 'Lo que puso', monto: 500000, fecha: Date.now() });
  const deuda = async () => (await pedir('GET', '/api/admin/cuentas')).datos.deudas[0];
  const { id: deuda_id } = await deuda();
  const puestos = async () => {
    const s = (await pedir('GET', '/api/socios/saldos')).datos;
    return ['David', 'Nathan'].map((n) => s.find((x) => x.nombre === n)).map((x) => x.aportes + x.ajustes_a_favor - x.ajustes_en_contra);
  };
  const pagar = (monto, de_socio) => pedir('POST', '/api/admin/pagos', { uuid: u(), deuda_id, monto, de_socio, fecha: Date.now() });
  assert.equal((await pagar(100, id.Nathan)).estado, 400);
  assert.equal((await pagar(100000, id.David)).estado, 201);
  assert.deepEqual(await puestos(), [600000, 400000]);
  assert.equal((await pagar(50000)).estado, 201); // la tienda: baja la deuda y nada más
  assert.deepEqual(await puestos(), [600000, 400000]);
  assert.equal((await deuda()).falta, 350000);
  for (const p of (await pedir('GET', '/api/admin/cuentas')).datos.pagos.filter((x) => x.deuda_id === deuda_id)) await pedir('POST', `/api/admin/pagos/${p.id}/anular`);
  assert.deepEqual(await puestos(), [500000, 500000]);
  assert.equal((await deuda()).falta, 500000);
});

test('cierres: siguen uno tras otro, cuadran y solo se anula el último', async () => {
  const inicio = Date.now() - 3600e3;
  const ver = async () => (await pedir('GET', `/api/admin/cierres?inicio=${inicio}`)).datos;
  const vacio = { fondo: 0, efectivo: 0, tarjeta: 0, transferencia: 0, salidas: 0 };
  const cerrar = async (o = {}) => { const { abierto } = await ver(); return pedir('POST', '/api/admin/cierres', { uuid: u(), inicio, desde: abierto.desde, ventas: abierto.ventas, ...vacio, ...o }); };
  await vender(2);
  const mala = (await vender(1)).datos;
  await pedir('POST', `/api/movimientos/${mala.id}/anular`);
  let r = await ver();
  assert.deepEqual([r.abierto.desde, r.abierto.ventas, r.abierto.unidades], [inicio, 5000, 2]);
  assert.equal((await cerrar({ efectivo: -1 })).estado, 400);
  assert.equal((await cerrar({ ventas: 4000 })).estado, 409); // no vio las ventas reales
  // 5000 = 3000 en efectivo (4000 contados - 2000 de fondo + 1000 que se sacaron) + 1500 + 500
  const id = u();
  const datos = { uuid: id, desde: inicio, ventas: 5000, fondo: 2000, efectivo: 4000, salidas: 1000, tarjeta: 1500, transferencia: 500 };
  assert.equal((await cerrar(datos)).estado, 201);
  assert.equal((await cerrar(datos)).estado, 201);
  r = await ver();
  assert.equal(r.lista.length, 1);
  assert.equal(r.lista[0].diferencia, 0);
  assert.deepEqual([r.abierto.desde, r.abierto.ventas], [r.lista[0].hasta, 0]);

  await new Promise((f) => setTimeout(f, 5));
  await vender(1);
  await new Promise((f) => setTimeout(f, 5));
  assert.equal((await cerrar({ efectivo: 2000 })).estado, 201);
  r = await ver();
  assert.deepEqual([r.lista[0].ventas, r.lista[0].diferencia], [2500, -500]);
  assert.equal((await pedir('POST', `/api/admin/cierres/${r.lista[1].id}/anular`)).estado, 409);
  assert.equal((await pedir('POST', `/api/admin/cierres/${r.lista[0].id}/anular`)).estado, 200);
  assert.equal((await ver()).abierto.ventas, 2500); // vuelve a quedar por cerrar
  assert.equal((await pedir('POST', '/api/admin/cierres/999/anular')).estado, 404);
});

test('ventas del panel: totales sin lo anulado y quién vendió', async () => {
  const { total, vendedores, lista } = (await pedir('GET', '/api/admin/ventas?desde=0')).datos;
  assert.deepEqual(total, { ventas: 7500, ganancia: 4500, unidades: 3, cuantas: 2 });
  assert.deepEqual(vendedores, [{ nombre: 'ron', ventas: 7500, unidades: 3 }]);
  assert.equal(lista.length, 3);
  assert.equal((await pedir('GET', '/api/admin/ventas?desde=x')).estado, 400);
});
