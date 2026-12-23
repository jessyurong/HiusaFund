-- Usernames for username/password login, plus a super_admin role.

ALTER TABLE users ADD COLUMN IF NOT EXISTS username text;

-- Backfill usernames from the email local part (deduplicated deterministically).
-- The legacy bootstrap row (email 'admin') gets a distinct username so it can
-- never collide with a real admin who chose the username "admin".
UPDATE users u
   SET username = CASE
         WHEN lower(u.email) = 'admin'
           THEN 'admin_bootstrap' || CASE WHEN n.rn > 1 THEN '_' || n.rn ELSE '' END
         WHEN n.rn = 1 THEN n.base
         ELSE n.base || '_' || n.rn
       END
  FROM (
    SELECT id,
           lower(split_part(email, '@', 1)) AS base,
           row_number() OVER (
             PARTITION BY lower(split_part(email, '@', 1))
             ORDER BY created_at, id
           ) AS rn
      FROM users
  ) n
 WHERE u.id = n.id
   AND u.username IS NULL;

-- Second pass: dedupe any username that collides with a generated/legacy one
-- (e.g. legacy admin -> admin_bootstrap vs an existing admin_bootstrap@...).
UPDATE users u
   SET username = u.username || '_' || n.rn
  FROM (
    SELECT id,
           row_number() OVER (
             PARTITION BY lower(username)
             ORDER BY created_at, id
           ) AS rn
      FROM users
  ) n
 WHERE u.id = n.id
   AND n.rn > 1;

ALTER TABLE users ALTER COLUMN username SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));

-- Replace the role check to include super_admin.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'users'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('treasurer', 'auditor', 'super_admin'));