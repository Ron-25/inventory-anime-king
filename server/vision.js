import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

// Reconoce productos por foto con DINOv2 (modelo abierto de Meta, licencia Apache 2.0).
// Todo corre en este servidor: ninguna foto sale a otro servicio.
// Cada foto se vuelve una "huella" de 768 números; dos fotos del mismo producto dan huellas parecidas.
const MEDIA = [0.485, 0.456, 0.406];
const DESV = [0.229, 0.224, 0.225];
const LADO = 224;
const MAX_EN_COLA = 6;

const aVector = (buf) => new Float32Array(new Uint8Array(buf).buffer);
const parecido = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

export async function crearVision({ db, dirFotos, modelo }) {
  if (!modelo || !fs.existsSync(modelo)) return null;
  // La librería trae telemetría de Microsoft; se apaga antes de cargarla para que nada salga del servidor.
  process.env.ORT_DISABLE_TELEMETRY = '1';
  const { default: ort } = await import('onnxruntime-node');
  const sesion = await ort.InferenceSession.create(modelo, { intraOpNumThreads: 2, graphOptimizationLevel: 'all' });

  // Una foto a la vez: así el servidor nunca se queda sin aire por varias búsquedas juntas.
  let cola = Promise.resolve();
  let enCola = 0;
  const turno = (fn) => {
    enCola++;
    const r = cola.then(fn).finally(() => enCola--);
    cola = r.catch(() => {});
    return r;
  };

  async function huella(entrada) {
    const { data } = await sharp(entrada, { limitInputPixels: 50_000_000 }).rotate().flatten({ background: '#fff' })
      .resize(LADO, LADO, { fit: 'cover', kernel: 'cubic' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const n = LADO * LADO;
    const t = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) t[c * n + i] = (data[i * 3 + c] / 255 - MEDIA[c]) / DESV[c];
    const salida = await sesion.run({ pixel_values: new ort.Tensor('float32', t, [1, 3, LADO, LADO]) });
    // Token general + promedio de los pedacitos de la imagen, normalizado.
    const h = salida.last_hidden_state.data;
    const d = salida.last_hidden_state.dims[2];
    const pedazos = h.length / d - 1;
    const v = new Float32Array(d * 2);
    for (let j = 0; j < d; j++) v[j] = h[j];
    for (let k = 1; k <= pedazos; k++) for (let j = 0; j < d; j++) v[d + j] += h[k * d + j] / pedazos;
    let largo = 0;
    for (const x of v) largo += x * x;
    largo = Math.sqrt(largo) || 1;
    for (let j = 0; j < v.length; j++) v[j] /= largo;
    return v;
  }

  const memoria = new Map(db.prepare('SELECT foto, vector FROM huellas').all().map((r) => [r.foto, aVector(r.vector)]));
  const guardar = db.prepare('INSERT OR REPLACE INTO huellas (foto, vector) VALUES (?, ?)');
  const borrar = db.prepare('DELETE FROM huellas WHERE foto = ?');
  const conFoto = db.prepare('SELECT id, foto FROM productos WHERE foto IS NOT NULL AND archivado_en IS NULL');

  async function indexar(foto) {
    if (memoria.has(foto)) return;
    const v = await turno(() => huella(path.join(dirFotos, `${foto}.webp`)));
    guardar.run(foto, Buffer.from(v.buffer));
    memoria.set(foto, v);
  }

  function olvidar(foto) {
    borrar.run(foto);
    memoria.delete(foto);
  }

  // Al arrancar: saca la huella de las fotos que aún no la tienen y borra las que ya no se usan.
  async function ponerAlDia() {
    const usadas = new Set(db.prepare('SELECT foto FROM productos WHERE foto IS NOT NULL').pluck().all());
    for (const foto of memoria.keys()) if (!usadas.has(foto)) olvidar(foto);
    let nuevas = 0;
    for (const { foto } of conFoto.all()) {
      if (memoria.has(foto)) continue;
      try {
        await indexar(foto);
        nuevas++;
      } catch (e) {
        console.error(`No se pudo leer la foto ${foto}:`, e.message);
      }
    }
    return nuevas;
  }

  // Devuelve los productos más parecidos a la foto, del más al menos parecido.
  async function buscar(foto, cuantos = 5) {
    if (enCola >= MAX_EN_COLA) return null;
    const v = await turno(() => huella(foto));
    return conFoto.all()
      .filter((p) => memoria.has(p.foto))
      .map((p) => ({ id: p.id, parecido: Math.round(parecido(v, memoria.get(p.foto)) * 1000) / 1000 }))
      .sort((a, b) => b.parecido - a.parecido)
      .slice(0, cuantos);
  }

  return { indexar, olvidar, ponerAlDia, buscar, pendientes: () => conFoto.all().filter((p) => !memoria.has(p.foto)).length };
}
