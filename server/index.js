import { abrirDb } from './db.js';
import { crearApp } from './app.js';

const { PORT = '3000', DIR_DATOS = './datos', MONEDA = 'USD', DECIMALES = '2' } = process.env;
const produccion = process.env.NODE_ENV === 'production';

const db = abrirDb(DIR_DATOS);
const app = crearApp({ db, dirDatos: DIR_DATOS, seguro: produccion, proxy: produccion, moneda: MONEDA, decimales: Number(DECIMALES) });
const servidor = app.listen(Number(PORT), (err) => {
  if (err) throw err;
  console.log(`Anime King en http://localhost:${PORT}`);
  if (!db.prepare('SELECT 1 FROM usuarios').get()) console.log('Aún no hay usuarios. Crea el dueño con: npm run usuario -- TU_NOMBRE');
});

for (const s of ['SIGINT', 'SIGTERM']) {
  process.on(s, () => {
    servidor.close(() => { db.close(); process.exit(0); });
    servidor.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
