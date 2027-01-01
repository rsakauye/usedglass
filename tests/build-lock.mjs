// Serialize Astro builds started by parallel node --test files.
// Two builds sharing site/.astro or Vite caches can fail with
// "Cannot find the built path" for a layout script.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = path.join(ROOT, 'site', 'node_modules', '.ug-astro-build.lock');

export function withAstroBuildLock(fn) {
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  const start = Date.now();
  while (true) {
    try {
      fs.mkdirSync(LOCK);
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      if (Date.now() - start > 180000) throw new Error('timed out waiting for the Astro build lock');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(LOCK); } catch {}
  }
}
