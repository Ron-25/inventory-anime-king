import path from 'node:path';
import { abrirDb } from './db.js';
import { crearApp } from './app.js';
import { crearVision } from './vision.js';

const { PORT = '3000', DIR_DATOS = './datos', MONEDA = 'USD', DECIMALES = '2', MODELO = './modelos/dinov2-small.onnx' } = process.env;
const produccion = process.env.NODE_ENV === 'production';

const db = abrirDb(DIR_DATOS);
let vision = null;
try {
  vision = await crearVision({ db, dirFotos: path.resolve(DIR_DATOS, 'fotos'), modelo: MODELO });
  if (!vision) console.log('Buscar con foto está apagado: falta el modelo. Bájalo con: npm run modelo');
} catch (e) {
  console.error('Buscar con foto está apagado: no se pudo cargar el modelo.', e.message);
}
const app = crearApp({ db, dirDatos: DIR_DATOS, seguro: produccion, proxy: produccion, moneda: MONEDA, decimales: Number(DECIMALES), vision });
const servidor = app.listen(Number(PORT), (err) => {
  if (err) throw err;
  console.log(`Anime King en http://localhost:${PORT}`);
  if (!db.prepare('SELECT 1 FROM usuarios').get()) console.log('Aún no hay usuarios. Crea el dueño con: npm run usuario -- TU_NOMBRE');
  vision?.ponerAlDia().then((n) => n && console.log(`Buscar con foto: ${n} fotos nuevas reconocidas.`), (e) => console.error(e));
});

for (const s of ['SIGINT', 'SIGTERM']) {
  process.on(s, () => {
    servidor.close(() => { db.close(); process.exit(0); });
    servidor.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
