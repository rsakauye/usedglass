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
export const SITE_BUILD_LOCK = path.join(ROOT, 'site', '.site-build.lock');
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

function readLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    if (!raw) return null;
    const [pidText, tsText] = raw.split(/\s+/);
    const pid = Number(pidText);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { pid, ts: Number(tsText) || 0 };
  } catch {
    return null;
  }
}

function lockIsStale(lockPath) {
  if (!fs.existsSync(lockPath)) return false;
  const info = readLock(lockPath);
  // An unreadable or half-written lock is not stale. Deleting it would let two builds run.
  if (!info) return false;
  if (info.ts && Date.now() - info.ts > STALE_MS) return true;
  return !pidAlive(info.pid);
}

function clearStaleLock(lockPath) {
  if (!lockIsStale(lockPath)) return;
  try { fs.unlinkSync(lockPath); } catch { /* another waiter may have cleared it */ }
}

export function withSiteBuildLock(fn, lockPath = SITE_BUILD_LOCK) {
  const start = Date.now();
  for (;;) {
    clearStaleLock(lockPath);
    try {
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      fs.writeFileSync(lockPath, process.pid + ' ' + Date.now(), { flag: 'wx' });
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
      const info = readLock(lockPath);
      if (info && info.pid === process.pid) fs.unlinkSync(lockPath);
    } catch { /* the next waiter can recreate it */ }
  }
}
