// Crea la cuenta del dueño, o le cambia la contraseña si ya existe (y cierra sus sesiones).
import readline from 'node:readline';
import { abrirDb } from './db.js';
import { cifrarClave } from './auth.js';

const nombre = process.argv[2]?.trim();
if (!nombre || nombre.length > 50) {
  console.error('Uso: npm run usuario -- NOMBRE');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
process.stdout.write(`Contraseña para ${nombre} (mínimo 10 caracteres, no se ve al escribir): `);
rl._writeToOutput = () => {};
const clave = await new Promise((r) => { rl.once('line', r); rl.once('close', () => r('')); });
rl.close();
console.log();

if (clave.length < 10 || clave.length > 200) {
  console.error('La contraseña debe tener entre 10 y 200 caracteres.');
  process.exit(1);
}
const db = abrirDb(process.env.DIR_DATOS ?? './datos');
const hash = await cifrarClave(clave);
db.transaction(() => {
  db.prepare('INSERT INTO usuarios (nombre, clave, rol_id) VALUES (?, ?, (SELECT id FROM roles WHERE dueno = 1)) ON CONFLICT(nombre) DO UPDATE SET clave = excluded.clave, rol_id = excluded.rol_id, activo = 1').run(nombre, hash);
  db.prepare('DELETE FROM sesiones WHERE usuario_id = (SELECT id FROM usuarios WHERE nombre = ?)').run(nombre);
})();
db.close();
console.log(`Listo: ${nombre} ya puede entrar como dueño.`);
