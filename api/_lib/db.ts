import pg from 'pg';

const { Pool, types } = pg;

// int8 (centavos) and numeric (percentages) come back from pg as strings by
// default. Our values are always well inside Number.MAX_SAFE_INTEGER
// (9,007,199,254,740,991 centavos ≈ ₱90 billion), so numbers are safe and keep
// handlers free of BigInt juggling. Storage remains bigint in the database.
types.setTypeParser(types.builtins.INT8, (v: string) => Number(v));
types.setTypeParser(types.builtins.NUMERIC, (v: string) => Number(v));
// Keep `date` columns as plain 'YYYY-MM-DD' strings. pg's default parser turns
// them into JS Date objects in the *server's* timezone, which can shift an
// Asia/Manila calendar date by a day.
types.setTypeParser(types.builtins.DATE, (v: string) => v);

// Cache the pool on globalThis so warm invocations reuse connections.
const globalAny = globalThis as typeof globalThis & { __hiusaPool?: pg.Pool };

function createPool(): pg.Pool {
  // Server-only DB connection (Supabase transaction pooler). Never expose this
  // to the frontend; only server functions/api handlers should import this.
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const created = new Pool({
    connectionString: url,
    // Keep small for serverless + Supabase transaction pooler.
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  });
  // Idle-client errors (e.g. the database going away) must not crash the process
  // as an unhandled 'error' event; the next query will surface a real failure.
  created.on('error', (err) => {
    console.error('[db] idle client error:', err.message);
  });
  return created;
}

function getPool(): pg.Pool {
  if (!globalAny.__hiusaPool) globalAny.__hiusaPool = createPool();
  return globalAny.__hiusaPool;
}

// Defer pool creation until the first query so a missing DATABASE_URL is
// reported as a JSON handler error instead of crashing function startup.
export const pool: pg.Pool = new Proxy({} as pg.Pool, {
  get(_target, prop) {
    const current = getPool();
    const value = Reflect.get(current, prop, current);
    return typeof value === 'function' ? value.bind(current) : value;
  },
});

/** Close the shared pool (tests / graceful shutdown). Safe to call twice. */
export async function closePool(): Promise<void> {
  const current = globalAny.__hiusaPool;
  if (!current) return;
  delete globalAny.__hiusaPool;
  await current.end();
}

/** Either the pool or an open transaction client — both expose .query(). */
export type Queryable = pg.Pool | pg.PoolClient;

/**
 * Run `fn` inside a single database transaction. Commit on success,
 * rollback on any thrown error. ALL multi-step money writes MUST go
 * through this helper.
 */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // connection already broken — the original error is what matters
    }
    throw err;
  } finally {
    client.release();
  }
}
