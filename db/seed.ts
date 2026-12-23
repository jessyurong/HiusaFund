import { config } from 'dotenv';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { hash } from '@node-rs/argon2';
import { resolveAdminConfig } from '../api/_shared/admin';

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
           count_late_as_present, count_excused_as_present,
           membership_fee_centavos, monthly_dues_centavos, monthly_dues_due_day,
           absence_penalty_centavos, new_member_required_meetings, note
         )
         VALUES ($1, 5.000, 10.000, 3, 1000000, 4, 5, false, false, 2500, 2500, 1, 5000, 3, 'Initial settings')`,
        [manilaToday],
      );
      console.log(
        `settings seeded (effective ${manilaToday}): 5% interest, 10%/mo penalty, 3 grace days, ₱10,000 max, ₱25 membership fee, ₱25 monthly dues, ₱50 absence penalty, 3 meetings for new members`,
      );
    } else {
      console.log('settings already present — skipped');
    }

    // 2. env super-admin from env (no public sign-up anywhere in the app).
    //    Login uses ADMIN_USERNAME + ADMIN_PASSWORD; ADMIN_EMAIL is optional.
    const admin = resolveAdminConfig();
    if (admin.configured) {
      const { rowCount } = await client.query(
        'SELECT 1 FROM users WHERE lower(email) = lower($1)',
        [admin.email],
      );
      if (rowCount) {
        console.log(`user ${admin.email} already exists — skipped`);
      } else {
        await client.query(
          `INSERT INTO users (email, password_hash, display_name, username, role)
           VALUES ($1, $2, $3, $4, 'super_admin')`,
          [
            admin.email.toLowerCase(),
            await hash(process.env.ADMIN_PASSWORD as string),
            admin.name,
            admin.username,
          ],
        );
        console.log(`admin user created: ${admin.email} (${admin.username}, super_admin)`);
      }
    } else {
      console.log('ADMIN_USERNAME/ADMIN_EMAIL + ADMIN_PASSWORD not set — skipped env admin seed');
    }

    // 3. default bootstrap account (idempotent). The app disables this on the
    // first login once the env admin is configured.
    const defaultAdmin = {
      email: 'admin',
      username: 'admin_bootstrap',
      password: 'admin@123',
      name: 'Admin',
    };
    const existingAdmin = await client.query(
      'SELECT 1 FROM users WHERE lower(email) = lower($1) OR lower(username) = lower($2)',
      [defaultAdmin.email, defaultAdmin.username],
    );
    if (existingAdmin.rowCount) {
      console.log(`user ${defaultAdmin.email} already exists — skipped`);
    } else {
      await client.query(
        `INSERT INTO users (email, password_hash, display_name, username, role)
         VALUES ($1, $2, $3, $4, 'super_admin')`,
        [
          defaultAdmin.email,
          await hash(defaultAdmin.password),
          defaultAdmin.name,
          defaultAdmin.username,
        ],
      );
      console.log(`bootstrap admin created: ${defaultAdmin.email} (${defaultAdmin.username}, super_admin)`);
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
