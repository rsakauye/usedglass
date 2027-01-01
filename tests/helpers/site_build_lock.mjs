// Serialize Astro builds started by parallel node --test files. Two builds that
// share site/.astro can fail with "Cannot find the built path" even when they
// write to different output folders.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCK = path.join(ROOT, 'site', '.site-build.lock');
const WAIT_MS = 120000;

export function withSiteBuildLock(fn) {
  const start = Date.now();
  for (;;) {
    try {
      fs.mkdirSync(path.dirname(LOCK), { recursive: true });
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() - start > WAIT_MS) throw new Error('timed out waiting for the site build lock');
      execFileSync('sleep', ['0.2']);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(LOCK); } catch { /* the next waiter can recreate it */ }
  }
}
