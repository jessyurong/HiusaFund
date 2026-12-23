import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireUser } from '../../_lib/auth';
import { handler, json, requireMethod } from '../../_lib/http';

export default handler(async (req: VercelRequest, res: VercelResponse) => {
  requireMethod(req, 'GET');
  const user = await requireUser(req);
  json(res, 200, { user });
});
