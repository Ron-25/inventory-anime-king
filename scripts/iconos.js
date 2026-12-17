// Genera los íconos de la app a partir de la corona del logo: npm run iconos -- public/corona.svg
import sharp from 'sharp';
const origen = process.argv[2] ?? 'public/corona.svg';
const fondo = '#14c29b';
for (const [archivo, lado] of [['icono-192.png', 192], ['icono-512.png', 512], ['apple-touch-icon.png', 180]]) {
  const interior = Math.round(lado * 0.72);
  const logo = await sharp(origen, { density: 600 }).resize(interior, interior, { fit: 'contain', background: '#0000' }).png().toBuffer();
  await sharp({ create: { width: lado, height: lado, channels: 3, background: fondo } }).composite([{ input: logo }]).png().toFile(`public/${archivo}`);
}
