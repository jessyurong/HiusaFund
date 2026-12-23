import { config } from 'dotenv';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { hash } from '@node-rs/argon2';

config();

/**
 * Seeds (idempotent):
 *   1. the first settings version (interest / penalty / grace / max loan)
 *   2. the admin treasurer from ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME
 */
export async function runSeed(connectionString = process.env.DATABASE_URL): Promise<void> {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set.');
  }

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    // 1. default settings version, effective today in Asia/Manila
    const manilaToday = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const existing = await client.query('SELECT 1 FROM settings LIMIT 1');
    if (!existing.rowCount) {
      await client.query(
        `INSERT INTO settings (
           effective_from, interest_rate_pct, penalty_rate_pct, grace_days, max_loan_centavos,
           attendance_required_count, attendance_window_size,
           count_late_as_present, count_excused_as_present, note
         )
         VALUES ($1, 5.000, 3.000, 3, 1000000, 4, 5, false, false, 'Initial settings')`,
        [manilaToday],
      );
      console.log(
        `settings seeded (effective ${manilaToday}): 5% interest, 3%/mo penalty, 3 grace days, ₱10,000 max`,
      );
    } else {
      console.log('settings already present — skipped');
    }

    // 2. admin treasurer from env (no public sign-up anywhere in the app)
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (email && password) {
      const name = process.env.ADMIN_NAME || 'Treasurer Admin';
      const { rowCount } = await client.query(
        'SELECT 1 FROM users WHERE lower(email) = lower($1)',
        [email],
      );
      if (rowCount) {
        console.log(`user ${email} already exists — skipped`);
      } else {
        if (password.length < 8) {
          throw new Error('ADMIN_PASSWORD must be at least 8 characters.');
        }
        await client.query(
          `INSERT INTO users (email, password_hash, display_name, role)
           VALUES ($1, $2, $3, 'treasurer')`,
          [email.toLowerCase(), await hash(password), name],
        );
        console.log(`admin user created: ${email} (treasurer)`);
      }
    } else {
      console.log('ADMIN_EMAIL / ADMIN_PASSWORD not set — skipped env admin seed');
    }

    // 3. default full-admin account (idempotent). Role "treasurer" is full access.
    const defaultAdmin = { email: 'admin', password: 'admin@123', name: 'Admin' };
    const existingAdmin = await client.query(
      'SELECT 1 FROM users WHERE lower(email) = lower($1)',
      [defaultAdmin.email],
    );
    if (existingAdmin.rowCount) {
      console.log(`user ${defaultAdmin.email} already exists — skipped`);
    } else {
      await client.query(
        `INSERT INTO users (email, password_hash, display_name, role)
         VALUES ($1, $2, $3, 'treasurer')`,
        [defaultAdmin.email, await hash(defaultAdmin.password), defaultAdmin.name],
      );
      console.log(`admin user created: ${defaultAdmin.email} (treasurer)`);
    }
  } finally {
    await client.end();
  }
}

const isDirect =
  !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  runSeed().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
