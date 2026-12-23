// Boots embedded Postgres + migrations + seed + local API server on :3000
// and the Vite dev server on :5173, so `pnpm dev` works without Vercel CLI
// or a Neon database.
//
//   npm run dev

import { config } from 'dotenv';
import { createServer as createViteServer } from 'vite';
import { resolveAdminConfig } from '../api/_shared/admin';
import { startLocalDb } from './local-db';

// Load .env before applying local-dev defaults (dotenv does not override existing vars).
config();

async function main() {
  const db = await startLocalDb();
  process.env.DATABASE_URL = db.url;
  process.env.SESSION_SECRET ||= 'local-dev-secret-0123456789abcdef';
  process.env.ADMIN_EMAIL ||= 'treasurer@hiusa.local';
  process.env.ADMIN_PASSWORD ||= 'treasurer-pass-1';
  process.env.ADMIN_NAME ||= 'Treasurer Admin';
  delete process.env.VERCEL;

  const { runMigrations } = await import('../db/migrate');
  const { runSeed } = await import('../db/seed');
  const { startTestServer } = await import('./server');

  await runMigrations(db.url);
  await runSeed(db.url);

  const server = await startTestServer(3000);

  // Demo data for local development (set SKIP_SAMPLE_DATA=1 to start empty).
  if (process.env.SKIP_SAMPLE_DATA !== '1') {
    const { runSampleData, sampleSummaryLines } = await import('../db/sample');
    const adminConfig = resolveAdminConfig();
    const summary = await runSampleData(server.url, {
      username: adminConfig.username,
      email: process.env.ADMIN_EMAIL!,
      password: process.env.ADMIN_PASSWORD!,
      log: (message) => console.log(message),
    });
    for (const line of sampleSummaryLines(summary)) console.log(line);
  }

  const vite = await createViteServer({
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
  });
  await vite.listen();

  console.log(`\nLocal API ready at ${server.url}`);
  console.log('Local app ready at http://127.0.0.1:5173');
  const adminConfig = resolveAdminConfig();
  console.log(
    `Admin login: username "${adminConfig.username}" / password "${process.env.ADMIN_PASSWORD}" (${adminConfig.email})\n`,
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const { closePool } = await import('../api/_lib/db');
    await vite.close().catch(() => {});
    await closePool().catch(() => {});
    await server.close().catch(() => {});
    await db.stop().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
