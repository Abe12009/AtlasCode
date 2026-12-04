import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unlockLessons } from './unlock-lessons';

/**
 * `unlockLessons` used to swallow every `sqlite3.OperationalError` and report
 * success. A database locked by the running backend therefore seeded nothing,
 * the account stayed gated, and the spec failed much later as a missing
 * element with no mention of seeding. These tests pin the two halves of the
 * fix: a busy database is retried, and a database that stays busy throws.
 *
 * Runs against a throwaway SQLite file via ATLASCODE_E2E_DB -- never
 * `backend/atlascode.db`.
 */

const PY = ['python', 'python3'].find((bin) => {
  try {
    execFileSync(bin, ['-c', 'import sqlite3'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});

let dir: string;
let db: string;
let locker: ChildProcess | null = null;

const SCHEMA = `
import sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("create table users (id integer primary key, email text)")
con.execute("create table lesson_progress (id integer primary key autoincrement,"
            " user_id integer, lesson_id integer, status text, xp_earned integer,"
            " current_block integer, created_at text, updated_at text)")
con.execute("insert into users (id, email) values (1, 'seeded@example.com')")
con.commit(); con.close()
`;

/** Hold an EXCLUSIVE transaction open so every other writer sees "locked". */
const LOCK = `
import sqlite3, sys, time
con = sqlite3.connect(sys.argv[1], isolation_level=None)
con.execute("begin exclusive")
print("locked", flush=True)
time.sleep(float(sys.argv[2]))
`;

beforeAll(() => {
  if (!PY) return;
  dir = mkdtempSync(path.join(tmpdir(), 'atlascode-unlock-'));
  db = path.join(dir, 'test.db');
  execFileSync(PY, ['-c', SCHEMA, db]);
  process.env.ATLASCODE_E2E_DB = db;
});

afterEach(() => {
  locker?.kill();
  locker = null;
});

afterAll(() => {
  delete process.env.ATLASCODE_E2E_DB;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function holdLock(seconds: number): Promise<void> {
  locker = spawn(PY!, ['-c', LOCK, db, String(seconds)], { stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('locker never reported')), 10000);
    locker!.stdout!.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('locked')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

const rows = () =>
  Number(execFileSync(PY!, ['-c',
    'import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute("select count(*) from lesson_progress").fetchone()[0])',
    db], { encoding: 'utf8' }).trim());

describe.skipIf(!PY)('unlockLessons', () => {
  it('seeds a row per lesson when the database is free', () => {
    expect(unlockLessons('seeded@example.com', [9, 36])).toBe(true);
    expect(rows()).toBe(2);
  });

  it('throws, naming the lock, when the database stays busy', async () => {
    // Read the count first: an EXCLUSIVE transaction blocks readers too.
    const before = rows();
    await holdLock(8);
    expect(() => unlockLessons('seeded@example.com', [12, 38])).toThrowError(
      /could not seed lesson_progress for seeded@example\.com.*database is locked/s,
    );
    locker?.kill();
    locker = null;
    expect(rows(), 'a failed seed must not half-write').toBe(before);
  });

  it('throws when the user is not in the database', () => {
    expect(() => unlockLessons('nobody@example.com', [9])).toThrowError(
      /no user with email nobody@example\.com/,
    );
  });

  it('returns false, without throwing, when the database file is absent', () => {
    process.env.ATLASCODE_E2E_DB = path.join(dir, 'does-not-exist.db');
    expect(existsSync(process.env.ATLASCODE_E2E_DB)).toBe(false);
    expect(unlockLessons('seeded@example.com', [9])).toBe(false);
    process.env.ATLASCODE_E2E_DB = db;
  });
});
