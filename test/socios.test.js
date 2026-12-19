import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirDb } from '../server/db.js';
import { crearApp } from '../server/app.js';
import { cifrarClave } from '../server/auth.js';

let base, servidor, db, dir, cookie, dueno;

async function pedir(metodo, ruta, cuerpo) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { 'X-Anime-King': '1', 'Content-Type': 'application/json', cookie: cookie ?? '' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const tipo = r.headers.get('content-type') ?? '';
  return { estado: r.status, datos: tipo.includes('json') ? await r.json() : null };
}
const entrar = async (usuario, clave) => {
  cookie = '';
  const r = await fetch(base + '/api/entrar', {
    method: 'POST', headers: { 'X-Anime-King': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, clave }),
  });
  return r.headers.get('set-cookie').split(';')[0];
};
const como = async (c, f) => { cookie = c; try { return await f(); } finally { cookie = dueno; } };
const socio = async (nombre) => (await pedir('POST', '/api/socios', { nombre })).datos;
const anotar = (socio_id, tipo, monto, extra = {}) => pedir('POST', '/api/socios/movimientos', { socio_id, tipo, monto, ...extra });
const saldo = async (id) => (await pedir('GET', '/api/socios/saldos')).datos.find((s) => s.id === id);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-socios-'));
  db = abrirDb(dir);
  db.prepare('INSERT INTO usuarios (nombre, clave, rol_id) VALUES (?, ?, 1)').run('ron', await cifrarClave('clave-de-prueba'));
  servidor = crearApp({ db, dirDatos: dir, seguro: false }).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  base = `http://127.0.0.1:${servidor.address().port}`;
  cookie = dueno = await entrar('ron', 'clave-de-prueba');
});
after(() => { servidor.closeAllConnections(); servidor.close(); db.close(); fs.rmSync(dir, { recursive: true }); });

test('sin sesión no se ven los socios', async () => {
  await como('', async () => {
    for (const ruta of ['/api/socios', '/api/socios/movimientos', '/api/socios/saldos']) {
      assert.equal((await pedir('GET', ruta)).estado, 401, ruta);
    }
  });
});

test('crear socios: pide nombre y no repite', async () => {
  assert.equal((await pedir('POST', '/api/socios', { nombre: '  ' })).estado, 400);
  const a = await socio('Kenji');
  assert.equal(a.nombre, 'Kenji');
  assert.equal((await pedir('POST', '/api/socios', { nombre: 'kenji' })).estado, 409);
  assert.ok((await pedir('GET', '/api/socios')).datos.some((s) => s.id === a.id));
});

test('el saldo suma aportes, resta retiros, suma gastos y respeta el signo de los ajustes', async () => {
  const s = await socio('Mika');
  assert.equal((await anotar(s.id, 'aporte', 100000)).estado, 201);
  await anotar(s.id, 'retiro', 30000);
  await anotar(s.id, 'gasto', 5000, { nota: 'Bolsas y cinta' });
  await anotar(s.id, 'ajuste', 2000);
  await anotar(s.id, 'ajuste', -500);
  assert.deepEqual(await saldo(s.id), {
    id: s.id, nombre: 'Mika', aportes: 100000, retiros: 30000, gastos: 5000, ajustes_a_favor: 2000, ajustes_en_contra: 500, saldo: 76500,
  });
  // Un socio sin movimientos aparece con saldo cero.
  const vacio = await socio('Sin nada');
  assert.equal((await saldo(vacio.id)).saldo, 0);
});

test('no se reparte nada: un gasto solo cuenta para quien lo pagó', async () => {
  const a = await socio('Paga');
  const b = await socio('No paga');
  await anotar(a.id, 'gasto', 9000);
  assert.equal((await saldo(a.id)).saldo, 9000);
  assert.equal((await saldo(b.id)).saldo, 0);
});

test('movimientos de socio: valida datos y se filtran por socio', async () => {
  const s = await socio('Filtro');
  const otro = await socio('Otro filtro');
  for (const [tipo, monto] of [['aporte', 0], ['aporte', -5], ['retiro', 1.5], ['gasto', '100'], ['ajuste', 0], ['regalo', 100]]) {
    assert.equal((await anotar(s.id, tipo, monto)).estado, 400, `${tipo} ${monto}`);
  }
  assert.equal((await anotar(s.id, 'aporte', 100, { fecha: 'ayer' })).estado, 400);
  assert.equal((await anotar(s.id, 'aporte', 100, { nota: 'x'.repeat(501) })).estado, 400);
  assert.equal((await anotar(999999, 'aporte', 100)).estado, 404);
  await anotar(s.id, 'aporte', 100, { fecha: 1700000000000, nota: '  Inicio  ' });
  await anotar(otro.id, 'aporte', 200);
  const lista = (await pedir('GET', `/api/socios/movimientos?socio=${s.id}`)).datos;
  assert.equal(lista.length, 1);
  assert.equal(lista[0].fecha, 1700000000000);
  assert.equal(lista[0].nota, 'Inicio');
  assert.equal(lista[0].creado_por, 'ron');
  assert.ok((await pedir('GET', '/api/socios/movimientos')).datos.some((m) => m.socio_id === otro.id));
});

test('anular un movimiento de socio conserva el historial y deja de sumar', async () => {
  const s = await socio('Anula');
  await anotar(s.id, 'aporte', 50000);
  const r = await anotar(s.id, 'retiro', 20000);
  assert.equal((await saldo(s.id)).saldo, 30000);
  assert.equal((await pedir('POST', `/api/socios/movimientos/${r.datos.id}/anular`)).estado, 200);
  assert.equal((await pedir('POST', `/api/socios/movimientos/${r.datos.id}/anular`)).estado, 200);
  assert.equal((await saldo(s.id)).saldo, 50000);
  const lista = (await pedir('GET', `/api/socios/movimientos?socio=${s.id}`)).datos;
  assert.equal(lista.length, 2);
  const anulado = lista.find((m) => m.id === r.datos.id);
  assert.ok(anulado.anulado_en);
  assert.equal(anulado.monto, 20000);
  assert.equal((await pedir('POST', '/api/socios/movimientos/999999/anular')).estado, 404);
});

test('permisos de socios: ver no deja anotar, gestionar incluye ver', async () => {
  const s = await socio('Permisos');
  const m = (await anotar(s.id, 'aporte', 1000)).datos;
  const crearRol = async (nombre, permisos) => {
    await pedir('POST', '/api/roles', { nombre, permisos });
    return (await pedir('GET', '/api/roles')).datos.roles.find((r) => r.nombre === nombre);
  };
  const usuario = async (nombre, rol) => {
    await pedir('POST', '/api/usuarios', { nombre, clave: `${nombre}-de-prueba`, rol_id: rol.id });
    const c = await entrar(nombre, `${nombre}-de-prueba`);
    cookie = dueno;
    return c;
  };
  const lector = await crearRol('Lector socios', ['socios.ver']);
  const gestor = await crearRol('Gestor socios', ['socios.gestionar']);
  assert.deepEqual(gestor.permisos, ['socios.ver', 'socios.gestionar']);

  const ver = ['/api/socios', '/api/socios/movimientos', '/api/socios/saldos'];
  const escribir = [
    () => pedir('POST', '/api/socios', { nombre: `Nuevo ${Math.random()}` }),
    () => anotar(s.id, 'aporte', 10),
    () => pedir('POST', `/api/socios/movimientos/${m.id}/anular`),
  ];

  // El empleado de siempre no tiene acceso a socios.
  const emp = await usuario('emp', { id: 2 });
  await como(emp, async () => {
    for (const r of ver) assert.equal((await pedir('GET', r)).estado, 403, r);
    for (const f of escribir) assert.equal((await f()).estado, 403);
  });
  const leo = await usuario('lee', lector);
  await como(leo, async () => {
    for (const r of ver) assert.equal((await pedir('GET', r)).estado, 200, r);
    for (const f of escribir) assert.equal((await f()).estado, 403);
  });
  const ges = await usuario('ges', gestor);
  await como(ges, async () => {
    for (const r of ver) assert.equal((await pedir('GET', r)).estado, 200, r);
    for (const f of escribir) assert.ok([200, 201].includes((await f()).estado));
  });
  // El dueño tiene los permisos nuevos sin tocar su rol.
  assert.ok((await pedir('GET', '/api/yo')).datos.permisos.includes('socios.gestionar'));
});
