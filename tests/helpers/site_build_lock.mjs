// Serialize Astro builds started by parallel node --test files. Two builds that
// share site/.astro can fail with "Cannot find the built path" even when they
// write to different output folders.
// The lock lives in this checkout (site/.site-build.lock), not in a shared temp
// folder, so two clones on one machine do not block each other.
// usedglass #36 adds the same helper path and lock file. After both merge, keep
// this one copy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LOCK = path.join(ROOT, 'site', '.site-build.lock');
const WAIT_MS = 120000;
const STALE_MS = 180000;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readLock() {
  try {
    const raw = fs.readFileSync(LOCK, 'utf8').trim();
    const [pidText, tsText] = raw.split(/\s+/);
    return { pid: Number(pidText), ts: Number(tsText) || 0 };
  } catch {
    return null;
  }
}

function lockIsStale() {
  const info = readLock();
  if (!info) return true;
  if (info.ts && Date.now() - info.ts > STALE_MS) return true;
  if (!pidAlive(info.pid)) return true;
  return false;
}

function clearStaleLock() {
  if (!fs.existsSync(LOCK)) return;
  if (!lockIsStale()) return;
  try { fs.unlinkSync(LOCK); } catch { /* another waiter may have cleared it */ }
}

export function withSiteBuildLock(fn) {
  const start = Date.now();
  for (;;) {
    clearStaleLock();
    try {
      fs.mkdirSync(path.dirname(LOCK), { recursive: true });
      fs.writeFileSync(LOCK, process.pid + ' ' + Date.now(), { flag: 'wx' });
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (Date.now() - start > WAIT_MS) throw new Error('timed out waiting for the site build lock');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
  try {
    return fn();
  } finally {
    try {
      const info = readLock();
      if (!info || info.pid === process.pid) fs.unlinkSync(LOCK);
    } catch { /* the next waiter can recreate it */ }
  }
}
