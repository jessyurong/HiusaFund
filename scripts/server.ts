// Minimal local HTTP adapter that exposes the Vercel handlers on a plain
// Node server, mimicking Vercel's req.query / req.body / res.status().

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ApiHandler } from '../api/_lib/http';

import * as loginModule from '../api/_routes/auth/login';
import * as logoutModule from '../api/_routes/auth/logout';
import * as meModule from '../api/_routes/auth/me';
import * as membersModule from '../api/_routes/members/index';
import * as memberModule from '../api/_routes/members/[id]';
import * as auditModule from '../api/_routes/audit/index';
import * as contributionsModule from '../api/_routes/contributions/index';
import * as loansModule from '../api/_routes/loans/index';
import * as loanModule from '../api/_routes/loans/[id]';
import * as paymentsModule from '../api/_routes/payments/index';
import * as paymentModule from '../api/_routes/payments/[id]';
import * as attendanceModule from '../api/_routes/attendance/index';
import * as meetingModule from '../api/_routes/attendance/[id]';
import * as settingsModule from '../api/_routes/settings/index';
import * as reportsModule from '../api/_routes/reports/index';
import * as memberReportModule from '../api/_routes/reports/member';
import * as reportExportModule from '../api/_routes/reports/export';
import * as expensesModule from '../api/_routes/expenses/index';
import * as patronageModule from '../api/_routes/patronage/index';
import * as patronageBatchModule from '../api/_routes/patronage/batches/index';
import * as patronageBatchPreviewModule from '../api/_routes/patronage/batches/preview';
import * as collectiblesModule from '../api/_routes/collectibles/index';
import * as collectiblePayModule from '../api/_routes/collectibles/pay';
import * as monthlyDuesModule from '../api/_routes/collectibles/monthly-dues';
import * as openingModule from '../api/_routes/fund/opening';
import * as financeHistoryModule from '../api/_routes/finance/history';
import * as usersModule from '../api/_routes/users/index';
import * as userModule from '../api/_routes/users/[id]';
import * as loanRequestsModule from '../api/_routes/loan-requests/index';
import * as loanRequestModule from '../api/_routes/loan-requests/[id]';
import * as loanRequestBadgeModule from '../api/_routes/loan-requests/badge';

// The API compiles to CommonJS (api/tsconfig.json) while the repo root is
// "type": "module"; tsx may hand us the CJS namespace instead of the default
// export. Accept either shape so local tests/dev use the same handlers Vercel runs.
function toHandler(module: unknown): ApiHandler {
  const seen = new Set<unknown>();
  const stack: unknown[] = [module];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'function') return current as ApiHandler;
    if (current && typeof current === 'object' && !seen.has(current)) {
      seen.add(current);
      const record = current as Record<string, unknown>;
      if (typeof record.default === 'function') return record.default as ApiHandler;
      if (typeof record.handler === 'function') return record.handler as ApiHandler;
      if ('default' in record) stack.push(record.default);
      if ('handler' in record) stack.push(record.handler);
    }
  }
  throw new TypeError('API handler is not a function');
}

const loginHandler = toHandler(loginModule);
const logoutHandler = toHandler(logoutModule);
const meHandler = toHandler(meModule);
const membersHandler = toHandler(membersModule);
const memberHandler = toHandler(memberModule);
const auditHandler = toHandler(auditModule);
const contributionsHandler = toHandler(contributionsModule);
const loansHandler = toHandler(loansModule);
const loanHandler = toHandler(loanModule);
const paymentsHandler = toHandler(paymentsModule);
const paymentHandler = toHandler(paymentModule);
const attendanceHandler = toHandler(attendanceModule);
const meetingHandler = toHandler(meetingModule);
const settingsHandler = toHandler(settingsModule);
const reportsHandler = toHandler(reportsModule);
const memberReportHandler = toHandler(memberReportModule);
const reportExportHandler = toHandler(reportExportModule);
const expensesHandler = toHandler(expensesModule);
const patronageHandler = toHandler(patronageModule);
const patronageBatchHandler = toHandler(patronageBatchModule);
const patronageBatchPreviewHandler = toHandler(patronageBatchPreviewModule);
const collectiblesHandler = toHandler(collectiblesModule);
const collectiblePayHandler = toHandler(collectiblePayModule);
const monthlyDuesHandler = toHandler(monthlyDuesModule);
const openingHandler = toHandler(openingModule);
const financeHistoryHandler = toHandler(financeHistoryModule);
const usersHandler = toHandler(usersModule);
const userHandler = toHandler(userModule);
const loanRequestsHandler = toHandler(loanRequestsModule);
const loanRequestHandler = toHandler(loanRequestModule);
const loanRequestBadgeHandler = toHandler(loanRequestBadgeModule);

interface Route {
  method: string;
  pattern: RegExp;
  paramNames: string[];
  handler: ApiHandler;
}

const routes: Route[] = [
  { method: 'POST', pattern: /^\/api\/auth\/login$/, paramNames: [], handler: loginHandler },
  { method: 'POST', pattern: /^\/api\/auth\/logout$/, paramNames: [], handler: logoutHandler },
  { method: 'GET', pattern: /^\/api\/auth\/me$/, paramNames: [], handler: meHandler },
  { method: 'GET', pattern: /^\/api\/members$/, paramNames: [], handler: membersHandler },
  { method: 'POST', pattern: /^\/api\/members$/, paramNames: [], handler: membersHandler },
  {
    method: 'GET',
    pattern: /^\/api\/members\/([^/]+)$/,
    paramNames: ['id'],
    handler: memberHandler,
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/members\/([^/]+)$/,
    paramNames: ['id'],
    handler: memberHandler,
  },
  { method: 'GET', pattern: /^\/api\/audit$/, paramNames: [], handler: auditHandler },
  {
    method: 'GET',
    pattern: /^\/api\/contributions$/,
    paramNames: [],
    handler: contributionsHandler,
  },
  {
    method: 'POST',
    pattern: /^\/api\/contributions$/,
    paramNames: [],
    handler: contributionsHandler,
  },
  { method: 'GET', pattern: /^\/api\/loans$/, paramNames: [], handler: loansHandler },
  { method: 'POST', pattern: /^\/api\/loans$/, paramNames: [], handler: loansHandler },
  {
    method: 'GET',
    pattern: /^\/api\/loans\/([^/]+)$/,
    paramNames: ['id'],
    handler: loanHandler,
  },
  { method: 'GET', pattern: /^\/api\/payments$/, paramNames: [], handler: paymentsHandler },
  { method: 'POST', pattern: /^\/api\/payments$/, paramNames: [], handler: paymentsHandler },
  {
    method: 'GET',
    pattern: /^\/api\/payments\/([^/]+)$/,
    paramNames: ['id'],
    handler: paymentHandler,
  },
  { method: 'GET', pattern: /^\/api\/attendance$/, paramNames: [], handler: attendanceHandler },
  { method: 'POST', pattern: /^\/api\/attendance$/, paramNames: [], handler: attendanceHandler },
  {
    method: 'GET',
    pattern: /^\/api\/attendance\/([^/]+)$/,
    paramNames: ['id'],
    handler: meetingHandler,
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/attendance\/([^/]+)$/,
    paramNames: ['id'],
    handler: meetingHandler,
  },
  { method: 'GET', pattern: /^\/api\/settings$/, paramNames: [], handler: settingsHandler },
  { method: 'POST', pattern: /^\/api\/settings$/, paramNames: [], handler: settingsHandler },
  { method: 'GET', pattern: /^\/api\/reports$/, paramNames: [], handler: reportsHandler },
  {
    method: 'GET',
    pattern: /^\/api\/reports\/member$/,
    paramNames: [],
    handler: memberReportHandler,
  },
  {
    method: 'GET',
    pattern: /^\/api\/reports\/export$/,
    paramNames: [],
    handler: reportExportHandler,
  },
  { method: 'GET', pattern: /^\/api\/expenses$/, paramNames: [], handler: expensesHandler },
  { method: 'POST', pattern: /^\/api\/expenses$/, paramNames: [], handler: expensesHandler },
  { method: 'GET', pattern: /^\/api\/patronage$/, paramNames: [], handler: patronageHandler },
  { method: 'POST', pattern: /^\/api\/patronage$/, paramNames: [], handler: patronageHandler },
  {
    method: 'POST',
    pattern: /^\/api\/patronage\/batches$/,
    paramNames: [],
    handler: patronageBatchHandler,
  },
  {
    method: 'POST',
    pattern: /^\/api\/patronage\/batches\/preview$/,
    paramNames: [],
    handler: patronageBatchPreviewHandler,
  },
  {
    method: 'GET',
    pattern: /^\/api\/collectibles$/,
    paramNames: [],
    handler: collectiblesHandler,
  },
  {
    method: 'POST',
    pattern: /^\/api\/collectibles$/,
    paramNames: [],
    handler: collectiblesHandler,
  },
  {
    method: 'POST',
    pattern: /^\/api\/collectibles\/pay$/,
    paramNames: [],
    handler: collectiblePayHandler,
  },
  {
    method: 'POST',
    pattern: /^\/api\/collectibles\/monthly-dues$/,
    paramNames: [],
    handler: monthlyDuesHandler,
  },
  {
    method: 'GET',
    pattern: /^\/api\/fund\/opening$/,
    paramNames: [],
    handler: openingHandler,
  },
  { method: 'GET', pattern: /^\/api\/finance\/history$/, paramNames: [], handler: financeHistoryHandler },
  {
    method: 'POST',
    pattern: /^\/api\/fund\/opening$/,
    paramNames: [],
    handler: openingHandler,
  },
  { method: 'GET', pattern: /^\/api\/users$/, paramNames: [], handler: usersHandler },
  { method: 'POST', pattern: /^\/api\/users$/, paramNames: [], handler: usersHandler },
  {
    method: 'GET',
    pattern: /^\/api\/users\/([^/]+)$/,
    paramNames: ['id'],
    handler: userHandler,
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/users\/([^/]+)$/,
    paramNames: ['id'],
    handler: userHandler,
  },
  {
    method: 'GET',
    pattern: /^\/api\/loan-requests$/,
    paramNames: [],
    handler: loanRequestsHandler,
  },
  {
    method: 'POST',
    pattern: /^\/api\/loan-requests$/,
    paramNames: [],
    handler: loanRequestsHandler,
  },
  {
    method: 'GET',
    pattern: /^\/api\/loan-requests\/badge$/,
    paramNames: [],
    handler: loanRequestBadgeHandler,
  },
  {
    method: 'GET',
    pattern: /^\/api\/loan-requests\/([^/]+)$/,
    paramNames: ['id'],
    handler: loanRequestHandler,
  },
  {
    method: 'PATCH',
    pattern: /^\/api\/loan-requests\/([^/]+)$/,
    paramNames: ['id'],
    handler: loanRequestHandler,
  },
];

type VercelRequest = IncomingMessage & {
  query: Record<string, string>;
  cookies: Record<string, string>;
  body: unknown;
  url: string;
};

type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  send: (body: unknown) => VercelResponse;
  json: (body: unknown) => VercelResponse;
  redirect: (statusOrUrl: string | number, url?: string) => VercelResponse;
};

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

export interface TestServer {
  url: string;
  close: () => Promise<void>;
}

export function startTestServer(port = 4310): Promise<TestServer> {
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = (req.method ?? 'GET').toUpperCase();

      const vReq = req as VercelRequest;
      vReq.url = req.url ?? '/';
      vReq.query = Object.fromEntries(url.searchParams);
      vReq.cookies = {};
      const cookieHeader = req.headers.cookie;
      if (cookieHeader) {
        for (const part of cookieHeader.split(';')) {
          const eq = part.indexOf('=');
          if (eq === -1) continue;
          try {
            vReq.cookies[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
          } catch {
            // ignore malformed cookie values
          }
        }
      }

      const findMatch = (checkMethod: boolean) => {
        for (const r of routes) {
          if (checkMethod && r.method !== method) continue;
          const m = url.pathname.match(r.pattern);
          if (!m) continue;
          r.paramNames.forEach((name, i) => {
            vReq.query[name] = decodeURIComponent(m[i + 1]);
          });
          return r;
        }
        return undefined;
      };
      // Prefer an exact method match; otherwise fall back to the path's handler
      // so the handler itself answers 405 (Vercel routes by file, not by method).
      const route = findMatch(true) ?? findMatch(false);

      if (!route) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'No such endpoint.' }));
        return;
      }

      if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
        vReq.body = await readJsonBody(req);
      }

      const vRes = res as VercelResponse;
      vRes.status = (code: number) => {
        res.statusCode = code;
        return vRes;
      };
      vRes.send = (body: unknown) => {
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        }
        res.end(body === undefined || body === null ? '' : String(body));
        return vRes;
      };
      vRes.json = (body: unknown) => {
        if (!res.headersSent) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        res.end(JSON.stringify(body));
        return vRes;
      };
      vRes.redirect = (statusOrUrl: string | number, url?: string) => {
        const status = typeof statusOrUrl === 'number' ? statusOrUrl : 302;
        const location = typeof statusOrUrl === 'number' ? (url ?? '/') : statusOrUrl;
        res.statusCode = status;
        res.setHeader('Location', location);
        res.end();
        return vRes;
      };

      await route.handler(vReq, vRes);
      if (!res.writableEnded) res.end();
    })().catch((err) => {
      console.error('[test-server] handler crashed:', err);
      if (!res.headersSent) res.statusCode = 500;
      if (!res.writableEnded) res.end(JSON.stringify({ error: 'handler crashed' }));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolve({
        url: `http://127.0.0.1:${actualPort}`,
        close: () =>
          new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
  });
}
