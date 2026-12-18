import path from 'node:path';
import { blobStorage, folderStorage } from '../obras/storage.js';

// Almacenamiento de fotografías y documentos de inmuebles (metadatos en PostgreSQL:
// marketing.property_media / property_documents). Dos contenedores PRIVADOS (sin acceso
// anónimo) con el mismo patrón de claves; lo que los separa es la ruta del backend que
// los sirve:
//   · público  → fotos y documentos marcados como públicos. El backend los entrega solo
//                si el inmueble está publicado (ver routes/inmuebles.js).
//   · privado  → titularidad, reformas, documentos administrativos y los archivos que el
//                administrador marque como privados. Solo salen por rutas de admin.
// Reutiliza la cuenta de Azure Blob de las obras (OBRA_ARCHIVOS_BLOB_URL con la identidad
// administrada, sin claves ni SAS); INMUEBLES_BLOB_URL / INMUEBLES_BLOB_CONNECTION_STRING
// permiten otra cuenta. Los contenedores se crean de antemano en producción
// (ledens/infra/setup-inmuebles-storage.sh). Sin Blob: una carpeta local, nunca en
// producción (el recurso /data es el de 1 GB de leads.jsonl) → 503.
//
// Las claves las construye siempre el servicio con uuids (<inmueble>/<archivo>[.thumb].<ext>).
export const KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}(\.thumb)?\.(webp|pdf)$/;

export function createInmueblesStorage(env = process.env) {
  const url = env.INMUEBLES_BLOB_URL || env.OBRA_ARCHIVOS_BLOB_URL;
  const connectionString = env.INMUEBLES_BLOB_CONNECTION_STRING || env.OBRA_ARCHIVOS_BLOB_CONNECTION_STRING;
  if (url || connectionString) {
    const opts = { pattern: KEY, url, connectionString };
    return {
      kind: 'blob',
      public: blobStorage(env, env.INMUEBLES_PUBLIC_CONTAINER || 'inmuebles-publico', opts),
      private: blobStorage(env, env.INMUEBLES_PRIVATE_CONTAINER || 'inmuebles-privado', opts),
    };
  }
  if (env.INMUEBLES_DIR || env.NODE_ENV !== 'production') {
    const dir = env.INMUEBLES_DIR || path.join(env.DATA_DIR || '/data', 'inmuebles');
    return { kind: 'folder', public: folderStorage(path.join(dir, 'publico'), KEY), private: folderStorage(path.join(dir, 'privado'), KEY) };
  }
  return null;
}

let shared;
export const getInmueblesStorage = () => (shared === undefined ? (shared = createInmueblesStorage()) : shared);

/** Lee un objeto completo en memoria (para moverlo de contenedor al cambiar su visibilidad). */
export async function readAll(store, key) {
  const { stream } = await store.get(key);
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}
