import { test } from 'node:test';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Con la base de datos caída al arrancar, las migraciones fallan: el importador de leads.jsonl (donde caen
// las solicitudes justo entonces) tiene que quedar programado igualmente.
test('el arranque programa la importación de leads.jsonl aunque fallen las migraciones', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reformas-arranque-'));
  await fs.writeFile(path.join(dir, 'leads.jsonl'), `${JSON.stringify({ name: 'Prueba', phone: '600000000', receivedAt: '2026-01-01T00:00:00Z' })}\n`);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: { ...process.env, DATABASE_URL: 'postgres://nadie:nada@127.0.0.1:1/ninguna', DATABASE_SSL: 'false', DATA_DIR: dir, PORT: '0' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  try {
    let log = '';
    await new Promise((resolve, reject) => {
      const tooLong = setTimeout(() => reject(new Error(`no se intentó la importación:\n${log}`)), 20_000);
      child.stderr.on('data', (d) => { log += d; if (log.includes('[reformas] importación fallida')) { clearTimeout(tooLong); resolve(); } });
      child.on('exit', () => { clearTimeout(tooLong); reject(new Error(`el proceso terminó sin intentar la importación:\n${log}`)); });
    });
  } finally {
    child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
