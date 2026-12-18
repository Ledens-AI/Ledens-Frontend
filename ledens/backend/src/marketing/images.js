import { createHash } from 'node:crypto';

// Procesado de imágenes subidas por el panel. Nada de lo que llega se guarda tal cual:
//   · el tipo se decide por los BYTES (JPEG, PNG o WebP; ni la extensión ni el
//     Content-Type declarado se usan para decidir);
//   · se decodifica con sharp (un fichero que solo lo parece falla aquí);
//   · se aplica la orientación EXIF y se re-codifica a WebP: sharp descarta TODOS los
//     metadatos al escribir (EXIF, GPS, XMP, IPTC, miniaturas embebidas) salvo que se
//     pida lo contrario, y aquí nunca se pide;
//   · se genera una versión completa (lado largo ≤ 2400 px) y una miniatura (≤ 480 px).
export class ImageError extends Error {
  constructor(status, message, code = 'image_invalid') { super(message); this.status = status; this.code = code; }
}

export const MAX_INPUT_PIXELS = 100_000_000; // protege la memoria frente a «bombas» de descompresión
export const MIN_SIDE = 300;
export const FULL_SIDE = 2400;
export const THUMB_SIDE = 480;
export const PLAN_SIDE = 3200;

export function sniffImage(b) {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.subarray(8, 12).toString('latin1');
    if (/^(heic|heix|heim|heis|hevc|hevx|mif1|msf1|avif)$/.test(brand)) return 'heif';
  }
  return null;
}

let sharpPromise;
const loadSharp = () => (sharpPromise ||= import('sharp').then((m) => m.default).catch((e) => { sharpPromise = undefined; throw e; }));

async function render(input, side, quality, effort = 4) {
  const { data, info } = await input.clone()
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    .webp({ quality, effort })
    .toBuffer({ resolveWithObject: true });
  return { buffer: data, width: info.width, height: info.height };
}

async function open(content, maxBytes) {
  if (!Buffer.isBuffer(content) || !content.length) throw new ImageError(400, 'El archivo está vacío');
  if (content.length > maxBytes) throw new ImageError(413, `La imagen supera el máximo de ${Math.round(maxBytes / 1024 / 1024)} MB`, 'image_too_large');
  const kind = sniffImage(content);
  if (kind === 'heif') throw new ImageError(415, 'Los formatos HEIC/HEIF no se admiten: exporta la foto como JPG o PNG', 'image_format');
  if (!kind) throw new ImageError(415, 'Formato no admitido: sube imágenes JPG, PNG o WebP', 'image_format');
  const sharp = await loadSharp();
  try {
    const input = sharp(content, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS, animated: false }).rotate();
    const meta = await sharp(content, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    if ((meta.pages || 1) > 1) throw new ImageError(415, 'No se admiten imágenes animadas', 'image_animated');
    // Con orientación EXIF 5–8 el ancho y el alto vienen intercambiados.
    const swap = meta.orientation >= 5;
    const w = swap ? meta.height : meta.width;
    const h = swap ? meta.width : meta.height;
    if (!w || !h) throw new ImageError(415, 'La imagen no se puede leer', 'image_corrupt');
    return { input, w, h };
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError(415, 'La imagen está dañada o no se puede leer', 'image_corrupt');
  }
}

/** Fotografía: versión completa + miniatura en WebP, sin metadatos. */
export async function processPhoto(content, { maxBytes }) {
  const { input, w, h } = await open(content, maxBytes);
  if (Math.max(w, h) < MIN_SIDE) throw new ImageError(422, `La fotografía es demasiado pequeña (mínimo ${MIN_SIDE} px en el lado largo)`, 'image_small');
  try {
    const full = await render(input, FULL_SIDE, 82);
    const thumb = await render(input, THUMB_SIDE, 74);
    return { full, thumb, sha256: createHash('sha256').update(full.buffer).digest('hex') };
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError(415, 'La imagen está dañada o no se puede leer', 'image_corrupt');
  }
}

/** Plano o etiqueta en formato imagen: una sola versión WebP sin metadatos. */
export async function processDocumentImage(content, { maxBytes }) {
  const { input } = await open(content, maxBytes);
  try {
    const full = await render(input, PLAN_SIDE, 86);
    return { full, sha256: createHash('sha256').update(full.buffer).digest('hex') };
  } catch {
    throw new ImageError(415, 'La imagen está dañada o no se puede leer', 'image_corrupt');
  }
}
