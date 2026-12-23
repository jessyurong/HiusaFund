import type { VercelRequest, VercelResponse } from '@vercel/node';
import { clearSessionCookie, destroySession, getSessionUser } from '../../_lib/auth';
import { withTransaction } from '../../_lib/db';
import { writeAudit } from '../../_lib/audit';
import { clientIp, handler, json, requireMethod } from '../../_lib/http';

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'POST');

  const user = await getSessionUser(req);

  await withTransaction(async (tx) => {
    if (user) {
      await writeAudit(
        tx,
        user,
        { action: 'auth.logout', entityType: 'user', entityId: user.id, ip: clientIp(req) },
      );
    }
    await destroySession(tx, req);
  });

  clearSessionCookie(res);
  json(res, 200, { ok: true });
});
