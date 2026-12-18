// Baja el modelo que reconoce productos por foto (DINOv2 small, Apache 2.0, unos 24 MB)
// y comprueba que sea exactamente el archivo esperado antes de guardarlo.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_MODELO = 'https://huggingface.co/Xenova/dinov2-small/resolve/c2bb04a51fab207c420665f1946016107bffc701/onnx/model_quantized.onnx';
const SHA256 = '3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917';
const destino = path.join(path.dirname(fileURLToPath(import.meta.url)), '../modelos/dinov2-small.onnx');

const huella = (buf) => createHash('sha256').update(buf).digest('hex');
if (fs.existsSync(destino) && huella(fs.readFileSync(destino)) === SHA256) {
  console.log('El modelo ya está listo.');
  process.exit(0);
}
const r = await fetch(URL_MODELO);
if (!r.ok) throw new Error(`No se pudo bajar el modelo (${r.status}).`);
const buf = Buffer.from(await r.arrayBuffer());
if (huella(buf) !== SHA256) throw new Error('El modelo bajado no es el esperado; no se guardó.');
fs.mkdirSync(path.dirname(destino), { recursive: true });
fs.writeFileSync(destino, buf);
console.log(`Modelo listo: ${destino}`);
