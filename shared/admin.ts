// Resolves the env-seeded admin identity. Shared by the API (login-time sync)
// and db/seed so both always agree on the username/email.
//
// Login uses ADMIN_USERNAME + ADMIN_PASSWORD. ADMIN_EMAIL is optional: when it
// is omitted, a placeholder email is derived from the username so the users
// table (which requires an email) still has a value.

export interface AdminConfig {
  email: string;
  username: string;
  name: string;
  configured: boolean;
}

function slug(localPart: string): string {
  return (
    localPart
      .toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_.-]/g, '') || 'admin'
  );
}

export function resolveAdminConfig(): AdminConfig {
  const email = (process.env.ADMIN_EMAIL ?? '').trim();
  const usernameInput = (process.env.ADMIN_USERNAME ?? '').trim();
  const password = process.env.ADMIN_PASSWORD ?? '';
  const passwordOk = password.length >= 8;

  const emailLooksValid = email.includes('@');
  const username = (usernameInput || (emailLooksValid ? email.split('@')[0] : '') || 'admin')
    .replace(/\s+/g, ' ');

  return {
    email: emailLooksValid ? email : `${slug(username)}@hiusa.local`,
    username,
    name: (process.env.ADMIN_NAME ?? '').trim() || 'Super Admin',
    configured: passwordOk && (emailLooksValid || usernameInput.length > 0),
  };
}