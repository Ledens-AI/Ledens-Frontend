import fs from 'node:fs';
import path from 'node:path';

// Todos los nombres «ri-…» escritos en el código (los iconos siempre se escriben enteros).
export function iconosUsados(dir) {
  const nombres = new Set();
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    if (!/\.(jsx?|css)$/.test(f) || f.endsWith('iconos.css')) continue;
    for (const [n] of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/(?<![\w-])ri-[a-z0-9]+(?:-[a-z0-9]+)*(?![\w-])/g)) nombres.add(n);
  }
  return [...nombres].sort();
}
