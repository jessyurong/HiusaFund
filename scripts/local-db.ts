// Boots a throwaway local Postgres (binaries via the embedded-postgres npm
// package) for local dev and end-to-end smoke tests. No sudo, no docker needed.
//
// Every run gets its own data directory and its own free port, so a dev
// server and a smoke test (or two runs) can never touch or kill each other's
// database.

import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const DB_ROOT = '/tmp/opencode';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => (port > 0 ? resolve(port) : reject(new Error('No free port found.'))));
    });
  });
}

export interface LocalDb {
  url: string;
  stop: () => Promise<void>;
}

export async function startLocalDb(): Promise<LocalDb> {
  const dbDir = `${DB_ROOT}/hiusa-pg-${process.pid}-${randomBytes(4).toString('hex')}`;
  const port = await freePort();
  mkdirSync(dbDir, { recursive: true });

  const pg = new EmbeddedPostgres({
    databaseDir: dbDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
  });

  await pg.initialise();
  await pg.start();
  await pg.createDatabase('hiusa');

  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/hiusa`,
    stop: async () => {
      try {
        await pg.stop();
      } finally {
        rmSync(dbDir, { recursive: true, force: true });
      }
    },
  };
}
