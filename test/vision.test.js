import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { abrirDb } from '../server/db.js';
import { crearApp } from '../server/app.js';
import { cifrarClave } from '../server/auth.js';
import { crearVision } from '../server/vision.js';

const MODELO = path.join(path.dirname(fileURLToPath(import.meta.url)), '../modelos/dinov2-small.onnx');
const hayModelo = fs.existsSync(MODELO);
const u = () => randomBytes(16).toString('hex');
const servidores = [];

async function levantar(conVision) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-vision-'));
  const db = abrirDb(dir);
  db.prepare('INSERT INTO usuarios (nombre, clave, rol_id) VALUES (?, ?, 1)').run('ron', await cifrarClave('clave-de-prueba'));
  const vision = conVision ? await crearVision({ db, dirFotos: path.join(dir, 'fotos'), modelo: MODELO }) : null;
  const servidor = crearApp({ db, dirDatos: dir, seguro: false, vision }).listen(0);
  await new Promise((r) => servidor.once('listening', r));
  servidores.push({ servidor, db, dir });
  const base = `http://127.0.0.1:${servidor.address().port}`;
  let cookie = '';
  const pedir = async (metodo, ruta, cuerpo) => {
    const foto = Buffer.isBuffer(cuerpo);
    const r = await fetch(base + ruta, {
      method: metodo,
      headers: { 'X-Anime-King': '1', 'Content-Type': foto ? 'image/jpeg' : 'application/json', cookie },
      body: cuerpo === undefined ? undefined : foto ? cuerpo : JSON.stringify(cuerpo),
    });
    return { estado: r.status, datos: await r.json().catch(() => null), r };
  };
  const { r } = await pedir('POST', '/api/entrar', { usuario: 'ron', clave: 'clave-de-prueba' });
  cookie = r.headers.get('set-cookie').split(';')[0];
  return { pedir, db, vision, salir: () => { cookie = ''; } };
}
after(() => {
  for (const { servidor, db, dir } of servidores) { servidor.closeAllConnections(); servidor.close(); db.close(); fs.rmSync(dir, { recursive: true }); }
});

// Dibujos distintos que hacen de "productos".
const DIBUJOS = {
  pelota: '<circle cx="200" cy="200" r="150" fill="#e63946"/><path d="M50 200h300M200 50v300" stroke="#fff" stroke-width="18"/>',
  estrella: '<path d="M200 40l45 110h115l-92 70 35 115-103-70-103 70 35-115-92-70h115z" fill="#1d4ed8"/>',
  rayas: [0, 1, 2, 3, 4, 5, 6].map((i) => `<rect x="40" y="${50 + i * 45}" width="320" height="22" fill="#16a34a"/>`).join(''),
  taza: '<rect x="90" y="110" width="180" height="210" rx="20" fill="#7c3aed"/><circle cx="300" cy="210" r="55" fill="none" stroke="#7c3aed" stroke-width="26"/>',
  rombos: '<path d="M200 40l70 80-70 80-70-80zM200 200l70 80-70 80-70-80zM80 120l60 80-60 80-60-80zM320 120l60 80-60 80-60-80z" fill="#f59e0b"/>',
};
const dibujo = (cuerpo) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#f4f4f0"/>${cuerpo}</svg>`));
// Como una foto del celular: girada, con otra luz, sobre una mesa y comprimida.
async function fotoDeCelular(cuerpo) {
  const objeto = await dibujo(cuerpo).rotate(10, { background: '#c8bca8' }).modulate({ brightness: 0.85 }).resize(300).png().toBuffer();
  return sharp({ create: { width: 380, height: 380, channels: 3, background: '#c8bca8' } })
    .composite([{ input: objeto, left: 46, top: 30 }]).jpeg({ quality: 70 }).toBuffer();
}

test('sin modelo, buscar con foto avisa que está apagado', async () => {
  const { pedir } = await levantar(false);
  assert.equal((await pedir('GET', '/api/config')).datos.buscarConFoto, false);
  const foto = await dibujo(DIBUJOS.pelota).jpeg().toBuffer();
  assert.equal((await pedir('POST', '/api/buscar-con-foto', foto)).estado, 503);
});

test('reconoce cada producto por una foto nueva y pide sesión', { skip: !hayModelo && 'falta el modelo (npm run modelo)' }, async () => {
  const { pedir, vision, db, salir } = await levantar(true);
  assert.equal((await pedir('GET', '/api/config')).datos.buscarConFoto, true);
  const ids = {};
  for (const [nombre, cuerpo] of Object.entries(DIBUJOS)) {
    const p = (await pedir('POST', '/api/productos', { uuid: u(), nombre, costo: 100, precio: 200, cantidad: 3 })).datos;
    assert.equal((await pedir('PUT', `/api/productos/${p.id}/foto`, await dibujo(cuerpo).png().toBuffer())).estado, 200);
    ids[nombre] = p.id;
  }
  await vision.ponerAlDia(); // espera a que todas las huellas estén listas
  assert.equal(db.prepare('SELECT COUNT(*) FROM huellas').pluck().get(), Object.keys(DIBUJOS).length);

  for (const [nombre, cuerpo] of Object.entries(DIBUJOS)) {
    const { estado, datos } = await pedir('POST', '/api/buscar-con-foto', await fotoDeCelular(cuerpo));
    assert.equal(estado, 200);
    assert.equal(datos.parecidos[0].id, ids[nombre], `debía reconocer ${nombre}`);
    assert.ok(datos.parecidos[0].parecido > datos.parecidos[1].parecido);
  }

  // Cambiar la foto reemplaza la huella; archivar saca al producto de los resultados.
  await pedir('PUT', `/api/productos/${ids.taza}/foto`, await dibujo(DIBUJOS.estrella).png().toBuffer());
  await vision.ponerAlDia();
  assert.equal(db.prepare('SELECT COUNT(*) FROM huellas').pluck().get(), Object.keys(DIBUJOS).length);
  await pedir('DELETE', `/api/productos/${ids.pelota}`);
  const { datos } = await pedir('POST', '/api/buscar-con-foto', await fotoDeCelular(DIBUJOS.pelota));
  assert.ok(!datos.parecidos.some((r) => r.id === ids.pelota));

  assert.equal((await pedir('POST', '/api/buscar-con-foto', Buffer.from('<script>'))).estado, 400);
  salir();
  assert.equal((await pedir('POST', '/api/buscar-con-foto', await fotoDeCelular(DIBUJOS.rayas))).estado, 401);
});
