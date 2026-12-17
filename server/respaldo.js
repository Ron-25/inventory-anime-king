// Copia segura de la base aunque la app esté en uso. Deja los últimos 14 respaldos.
import fs from 'node:fs';
import path from 'node:path';
import { abrirDb } from './db.js';

const datos = process.env.DIR_DATOS ?? './datos';
const dir = path.join(datos, 'respaldos');
fs.mkdirSync(dir, { recursive: true });
const destino = path.join(dir, `inventario-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.db`);
const db = abrirDb(datos);
await db.backup(destino);
db.close();
for (const viejo of fs.readdirSync(dir).filter((f) => /^inventario-.*\.db$/.test(f)).sort().slice(0, -14)) fs.rmSync(path.join(dir, viejo));
console.log(`Respaldo guardado en ${destino}`);
