// Serialize Astro builds started by parallel node --test files.
// Two builds sharing site/.astro or Vite caches can fail with
// "Cannot find the built path" for a layout script.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Keep the lock outside site/node_modules. npm ci deletes that folder and would drop the lock.
const LOCK = path.join(os.tmpdir(), 'usedglass-astro-build.lock');

export function withAstroBuildLock(fn) {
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
