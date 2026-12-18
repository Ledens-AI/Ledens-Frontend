import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { ImageError, processDocumentImage, sniffImage } from './images.js';

// Documentos subidos (planos, memorias de calidades, certificados, titularidad…): PDF o
// imagen. Se decide por los bytes; un PDF debe estar completo, abrirse y no llevar
// acciones activas (JavaScript, lanzar programas, ficheros embebidos). Las imágenes se
// re-codifican a WebP sin metadatos. Se descarga siempre como adjunto con
// `nosniff` y CSP sandbox (ver routes/inmuebles.js): estas comprobaciones son una capa
// más, no la única.
export const ACTIVE_PDF = /\/(JavaScript|JS|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|SubmitForm|ImportData)\b/;

export async function inspectDocument(content, { maxBytes }) {
  if (!Buffer.isBuffer(content) || !content.length) throw new ImageError(400, 'El archivo está vacío');
  if (content.length > maxBytes) throw new ImageError(413, `El archivo supera el máximo de ${Math.round(maxBytes / 1024 / 1024)} MB`, 'file_too_large');
  if (content.subarray(0, 5).toString('latin1') === '%PDF-') {
    let pages = 0;
    if (content.subarray(-1024).includes('%%EOF')) {
      try { pages = (await PDFDocument.load(content, { updateMetadata: false, ignoreEncryption: true })).getPageCount(); } catch { pages = 0; }
    }
    if (!pages) throw new ImageError(415, 'El PDF está dañado o no se puede leer', 'pdf_invalid');
    if (ACTIVE_PDF.test(content.toString('latin1'))) throw new ImageError(415, 'El PDF contiene elementos activos (scripts o archivos incrustados) y no se admite', 'pdf_active');
    return { mime: 'application/pdf', ext: 'pdf', buffer: content, sha256: createHash('sha256').update(content).digest('hex') };
  }
  if (sniffImage(content)) {
    const { full, sha256 } = await processDocumentImage(content, { maxBytes });
    return { mime: 'image/webp', ext: 'webp', buffer: full.buffer, sha256 };
  }
  throw new ImageError(415, 'Formato no admitido: sube un PDF o una imagen JPG, PNG o WebP', 'file_format');
}

/** Nombre de archivo como metadato (nunca como ruta): sin separadores ni caracteres de control. */
export function safeFilename(name) {
  if (typeof name !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = name.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
  return s || null;
}
