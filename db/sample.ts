import { config } from 'dotenv';
import { pathToFileURL } from 'node:url';
import { addMonths, manilaToday } from '../api/_shared/dates';
import { formatCentavos } from '../api/_shared/money';
import type { CollectibleCategory } from '../api/_shared/accounts';
import type {
  AttendanceStatus,
  Collectible,
  Contribution,
  Expense,
  Meeting,
  Member,
  OpeningBalance,
  PatronageDistribution,
} from '../api/_shared/domain';
import type { ReportsResponse } from '../api/_shared/reports';

config();

/**
 * Sample data aligned with the purok's paper FINAL FINANCIAL REPORT:
 *   Beginning Capital ₱94,043.00; Statement of Income totals ₱62,390.00;
 *   Expenses ₱43,890.00; Patronage Distributed ₱25,831.00; net deficit
 *   (₱7,331.00); Cash on Hand ₱79,864.00; Collectibles ₱6,848.00;
 *   Total Assets / Ending Fund Balance ₱86,712.00; Trial Balance ₱156,433.00.
 *
 * 10 members (1 inactive), 6 monthly meetings with attendance, income
 * receipts, collectibles (dues, absence penalties, membership fees, accrued
 * interest), operating expenses and patronage distributions — all posted
 * through the real HTTP API so journal entries, audit rows and idempotency
 * keys are exactly what the app produces. Safe to re-run: skips if members
 * already exist.
 */

interface SampleMember {
  key: string;
  fullName: string;
  phone: string;
  address: string;
  joinedOn: string;
  notes: string;
  status: 'active' | 'inactive';
  /** One status per monthly meeting, oldest first (6 meetings). */
  attendance: AttendanceStatus[];
}

interface SampleMeeting {
  date: string;
  title: string;
  notes: string;
}

interface SampleIncome {
  key: string;
  category: 'donation' | 'baka_head' | 'baboy_head' | 'dishwashing' | 'interest_income';
  amountPesos: string;
  payerName: string;
  note: string;
}

interface SampleCollectible {
  key: string;
  memberIndex: number;
  category: CollectibleCategory;
  description: string;
  amountPesos: string;
}

interface SampleExpense {
  key: string;
  category: string;
  description: string;
  amountPesos: string;
  payee: string;
}

interface SamplePatronage {
  memberIndex: number;
  amountPesos: string;
}

export interface SampleDataOptions {
  username?: string;
  email: string;
  password: string;
  log?: (message: string) => void;
}

export interface SampleDataSummary {
  skipped: boolean;
  message?: string;
  members: number;
  meetings: number;
  contributions: number;
  collectibles: number;
  expenses: number;
  patronageDistributions: number;
  statement?: {
    totalIncomeCentavos: number;
    totalExpensesCentavos: number;
    patronageDistributedCentavos: number;
    surplusBeforePatronageCentavos: number;
    netResultAfterDistributionCentavos: number;
    cashOnHandCentavos: number;
    collectiblesAndReceivablesCentavos: number;
    totalAssetsCentavos: number;
    beginningCapitalCentavos: number;
    endingFundBalanceCentavos: number;
    trialBalanceDebitCentavos: number;
    trialBalanceCreditCentavos: number;
    balanced: boolean;
  };
}

const PAPER = {
  beginningCapitalCentavos: 9404300,
  totalIncomeCentavos: 6239000,
  totalExpensesCentavos: 4389000,
  patronageDistributedCentavos: 2583100,
  surplusBeforePatronageCentavos: 1850000,
  netResultAfterDistributionCentavos: -733100,
  cashOnHandCentavos: 7986400,
  collectiblesCentavos: 684800,
  totalAssetsCentavos: 8671200,
  trialBalanceCentavos: 15643300,
} as const;

function buildSampleMembers(): SampleMember[] {
  const purok = (n: number) => `Purok ${n}, Brgy. San Isidro, Cabuyao City, Laguna`;
  return [
    {
      key: 'elena',
      fullName: 'Elena M. Bautista',
      phone: '0917 842 1153',
      address: purok(1),
      joinedOn: '2024-02-12',
      notes: 'Sari-sari store owner. Usually pays in cash at the monthly meeting.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'present', 'present', 'present'],
    },
    {
      key: 'ricardo',
      fullName: 'Ricardo D. Santos',
      phone: '0918 534 2097',
      address: purok(3),
      joinedOn: '2024-04-08',
      notes: 'Tricycle driver. Pays his monthly share via GCash.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'late', 'present', 'present'],
    },
    {
      key: 'lourdes',
      fullName: 'Maria Lourdes R. Reyes',
      phone: '0920 771 3462',
      address: purok(2),
      joinedOn: '2024-06-17',
      notes: 'Frozen goods vendor at the public market.',
      status: 'active',
      attendance: ['present', 'present', 'absent', 'present', 'present', 'present'],
    },
    {
      key: 'joel',
      fullName: 'Joel B. Mendoza',
      phone: '0921 665 8830',
      address: purok(5),
      joinedOn: '2024-09-14',
      notes: 'Carpenter.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'present', 'excused', 'present'],
    },
    {
      key: 'analyn',
      fullName: 'Analyn C. Garcia',
      phone: '0939 458 7120',
      address: purok(1),
      joinedOn: '2025-01-11',
      notes: 'Laundry shop owner.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'present', 'present', 'present'],
    },
    {
      key: 'marlon',
      fullName: 'Marlon P. Aquino',
      phone: '0947 332 6651',
      address: purok(4),
      joinedOn: '2025-03-08',
      notes: 'Carinderia cook.',
      status: 'active',
      attendance: ['present', 'present', 'late', 'present', 'present', 'present'],
    },
    {
      key: 'josephine',
      fullName: 'Josephine T. Ramos',
      phone: '0961 224 9087',
      address: purok(2),
      joinedOn: '2025-05-24',
      notes: 'Vegetable vendor at Cabuyao market.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'present', 'present', 'late'],
    },
    {
      key: 'danilo',
      fullName: 'Danilo V. Castillo',
      phone: '0975 610 4432',
      address: purok(5),
      joinedOn: '2025-08-09',
      notes: 'Electrician. Pays a larger monthly share through GCash.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'present', 'present', 'present'],
    },
    {
      key: 'grace',
      fullName: 'Grace A. Villanueva',
      phone: '0995 804 2216',
      address: purok(3),
      joinedOn: '2025-10-04',
      notes: 'Dressmaker and seamstress.',
      status: 'active',
      attendance: ['present', 'present', 'present', 'present', 'absent', 'present'],
    },
    {
      key: 'alfonso',
      fullName: 'Alfonso R. Flores',
      phone: '0917 903 5568',
      address: purok(4),
      joinedOn: '2024-03-02',
      notes: 'Moved to Quezon province; deactivated upon request. Record kept for transparency.',
      status: 'inactive',
      attendance: ['excused', 'absent', 'present', 'late', 'absent', 'excused'],
    },
  ];
}

function buildMeetings(today: string): SampleMeeting[] {
  const monthsAgo = [-5, -4, -3, -2, -1, 0];
  const titles = [
    'Fund orientation and first share collection',
    'Monthly meeting: share collection',
    'Monthly meeting: loan applications and share collection',
    'Monthly meeting: share collection',
    'Monthly meeting: share collection and due dates',
    'Monthly meeting: share collection and financial review',
  ];
  const notes = [
    'Purok assembly to explain the revolving fund rules and start the monthly share.',
    'Collected monthly shares and updated the member ledger.',
    'Reviewed loan applications and collected monthly shares.',
    'Collected shares and reminded members of upcoming loan due dates.',
    'Collected shares; reviewed upcoming and overdue loan dues.',
    'Collected shares and presented the fund report to the members.',
  ];
  return monthsAgo.map((offset, index) => ({
    date: addMonths(today, offset),
    title: titles[index],
    notes: notes[index],
  }));
}

function attendanceNote(status: AttendanceStatus): string | null {
  if (status === 'late') return 'Arrived after the roll call.';
  if (status === 'excused') return 'Excused - sent notice beforehand.';
  if (status === 'absent') return 'No notice given.';
  return null;
}

function buildIncome(): SampleIncome[] {
  return [
    {
      key: 'donation-1',
      category: 'donation',
      amountPesos: '3400',
      payerName: 'General fund donors',
      note: 'Donations per the paper financial report.',
    },
    {
      key: 'donation-2',
      category: 'donation',
      amountPesos: '647',
      payerName: 'General fund donors',
      note: 'Additional donation received — recorded late per the paper financial report.',
    },
    {
      key: 'baka',
      category: 'baka_head',
      amountPesos: '300',
      payerName: 'Baka/head buyers',
      note: 'Baka/head share per the paper financial report.',
    },
    {
      key: 'baboy',
      category: 'baboy_head',
      amountPesos: '100',
      payerName: 'Baboy/head buyers',
      note: 'Baboy/head share per the paper financial report.',
    },
    {
      key: 'dishwashing',
      category: 'dishwashing',
      amountPesos: '600',
      payerName: 'Dishwashing collections',
      note: 'Dishwashing collections per the paper financial report.',
    },
    {
      key: 'interest-cash',
      category: 'interest_income',
      amountPesos: '50495',
      payerName: 'Loan interest collections',
      note: 'Cash interest received per the paper financial report.',
    },
  ];
}

function buildCollectibles(): SampleCollectible[] {
  const duesPesos = [180, 220, 200, 150, 230, 190, 210, 160, 240, 200]; // ₱1,980
  const absencePesos = [250, 400, 150, 500, 300, 350, 200, 450, 325, 250]; // ₱3,175
  const items: SampleCollectible[] = [];

  duesPesos.forEach((pesos, index) => {
    items.push({
      key: `dues-${index + 1}`,
      memberIndex: index,
      category: 'monthly_dues',
      description: 'Unpaid monthly dues per the paper financial report.',
      amountPesos: String(pesos),
    });
  });

  absencePesos.forEach((pesos, index) => {
    items.push({
      key: `absence-${index + 1}`,
      memberIndex: index,
      category: 'absence_penalty',
      description: 'Absence penalty payable to the fund per the paper financial report.',
      amountPesos: String(pesos),
    });
  });

  // Membership fees: 5 members × ₱25 = ₱125
  for (let index = 0; index < 5; index++) {
    items.push({
      key: `membership-fee-${index + 1}`,
      memberIndex: index,
      category: 'membership_fee',
      description: 'Unpaid membership fee per the paper financial report.',
      amountPesos: '25',
    });
  }

  // Accrued interest still collectible: ₱1,568
  items.push({
    key: 'interest-receivable',
    memberIndex: 0,
    category: 'interest_income',
    description: 'Accrued interest receivable per the paper financial report.',
    amountPesos: '1568',
  });

  return items;
}

function buildExpenses(): SampleExpense[] {
  return [
    {
      key: '1',
      category: 'Livelihood supplies',
      description: 'Seedlings, feeds and supplies for the purok livelihood project.',
      amountPesos: '18500',
      payee: 'Cabuyao agri supply',
    },
    {
      key: '2',
      category: 'Meals & snacks',
      description: 'Meals and snacks during monthly meetings and work days.',
      amountPesos: '9890',
      payee: 'Purok canteen',
    },
    {
      key: '3',
      category: 'Transport & logistics',
      description: 'Transport of supplies and materials for the purok.',
      amountPesos: '7500',
      payee: 'Hauling services',
    },
    {
      key: '4',
      category: 'Repairs & maintenance',
      description: 'Minor repairs of purok equipment and facilities.',
      amountPesos: '5000',
      payee: 'Local carpenter and handyman',
    },
    {
      key: '5',
      category: 'Office supplies',
      description: 'Receipts, forms, ballpens and printing of records.',
      amountPesos: '3000',
      payee: 'Cabuyao stationery shop',
    },
  ];
}

function buildPatronage(): SamplePatronage[] {
  // Ten members, totalling ₱25,831.
  const amountsPesos = [2800, 3100, 2400, 1950, 2650, 2200, 2900, 2750, 3081, 2000];
  return amountsPesos.map((amount, index) => ({
    memberIndex: index,
    amountPesos: String(amount),
  }));
}

function pesoText(centavos: number): string {
  return centavos < 0 ? `(${formatCentavos(Math.abs(centavos))})` : formatCentavos(centavos);
}

function assertEqual(label: string, actual: number, expected: number): void {
  if (actual !== expected) {
    throw new Error(
      `Sample data self-check failed for ${label}: got ${actual}, expected ${expected}.`,
    );
  }
}

export async function runSampleData(
  baseUrl: string,
  options: SampleDataOptions,
): Promise<SampleDataSummary> {
  const base = baseUrl.replace(/\/+$/, '');
  const log = options.log ?? (() => {});
  let cookie: string | null = null;

  async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;

    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error(`${method} ${path} could not reach the API at ${base}.`);
    }

    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!res.ok) {
      const apiError =
        data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string'
          ? (data as { error: string }).error
          : `HTTP ${res.status}`;
      throw new Error(`${method} ${path} failed: ${apiError}`);
    }
    return data as T;
  }

  // 1. Sign in as the seeded admin (no public sign-up exists).
  const loginUsername = options.username ?? options.email.split('@')[0] ?? options.email;
  const loginRes = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: loginUsername, password: options.password }),
  });
  if (!loginRes.ok) {
    let detail = `HTTP ${loginRes.status}`;
    try {
      const parsed = JSON.parse(await loginRes.text()) as { error?: string };
      if (parsed.error) detail = parsed.error;
    } catch {
      // keep HTTP status as detail
    }
    throw new Error(
      `Could not sign in as ${loginUsername} (${detail}). Check ADMIN_USERNAME / ADMIN_PASSWORD.`,
    );
  }
  const setCookies =
    typeof loginRes.headers.getSetCookie === 'function'
      ? loginRes.headers.getSetCookie()
      : [loginRes.headers.get('set-cookie') ?? ''];
  const session = setCookies
    .flatMap((value) => value.split(/,(?=\s*hf_session=)/))
    .map((value) => value.split(';')[0].trim())
    .find((value) => value.startsWith('hf_session='));
  if (!session) {
    throw new Error('Signed in, but the API did not return a session cookie.');
  }
  cookie = session;

  // 2. Only seed an empty organization so running twice never duplicates records.
  const existing = await call<{ members: Member[] }>('GET', '/api/members?limit=1');
  if (existing.members.length > 0) {
    return {
      skipped: true,
      message: 'Members already exist — sample data was not added.',
      members: 0,
      meetings: 0,
      contributions: 0,
      collectibles: 0,
      expenses: 0,
      patronageDistributions: 0,
    };
  }

  const today = manilaToday();
  const monthStart = `${today.slice(0, 7)}-01`;
  const sampleMembers = buildSampleMembers();
  const meetings = buildMeetings(today);

  // 3. Members.
  const memberIds: string[] = [];
  for (const member of sampleMembers) {
    const created = await call<{ member: Member }>('POST', '/api/members', {
      fullName: member.fullName,
      phone: member.phone,
      address: member.address,
      joinedOn: member.joinedOn,
      notes: member.notes,
    });
    memberIds.push(created.member.id);
  }
  log(`  sample: created ${sampleMembers.length} members`);

  // 4. Monthly meetings with attendance for every member (oldest first).
  for (let index = 0; index < meetings.length; index++) {
    const meeting = meetings[index];
    const records = sampleMembers.map((member, memberIndex) => {
      const status = member.attendance[index] ?? 'absent';
      return {
        memberId: memberIds[memberIndex],
        status,
        note: attendanceNote(status),
      };
    });
    await call<{ meeting: Meeting }>('POST', '/api/attendance', {
      meetingDate: meeting.date,
      title: meeting.title,
      notes: meeting.notes,
      records,
    });
  }
  log(`  sample: created ${meetings.length} meetings with attendance`);

  // 5. Opening balance — Beginning Capital ₱94,043.00 in cash, dated last month
  //    so it is the opening position for the current-month report.
  const openingOn = addMonths(today, -1);
  await call<{ opening: OpeningBalance }>('POST', '/api/fund/opening', {
    cashPesos: '94043',
    collectiblesPesos: '0',
    occurredOn: openingOn,
    note: 'Starting capital per the paper financial report.',
    idempotencyKey: 'paper-opening',
  });

  // 6. Income received in cash (Donations, Baka/Head, Baboy/Head, Dishwashing,
  //    and the cash portion of Interest Income).
  const incomePlans = buildIncome();
  for (const plan of incomePlans) {
    await call<{ contribution: Contribution }>('POST', '/api/contributions', {
      category: plan.category,
      payerName: plan.payerName,
      note: plan.note,
      amountPesos: plan.amountPesos,
      receivedOn: today,
      method: 'cash',
      idempotencyKey: `paper-income-${plan.key}`,
    });
  }
  log(`  sample: recorded ${incomePlans.length} income receipts`);

  // 7. Collectibles still owed to the fund (Monthly Dues, Absence Penalties,
  //    Membership Fees and accrued Interest Income).
  const collectiblePlans = buildCollectibles();
  for (const plan of collectiblePlans) {
    await call<{ collectible: Collectible }>('POST', '/api/collectibles', {
      memberId: memberIds[plan.memberIndex],
      category: plan.category,
      description: plan.description,
      amountPesos: plan.amountPesos,
      chargedOn: today,
      idempotencyKey: `paper-collectible-${plan.key}`,
    });
  }
  log(`  sample: recorded ${collectiblePlans.length} collectibles`);

  // 8. Operating expenses.
  const expensePlans = buildExpenses();
  for (const plan of expensePlans) {
    await call<{ expense: Expense }>('POST', '/api/expenses', {
      category: plan.category,
      description: plan.description,
      amountPesos: plan.amountPesos,
      paidOn: today,
      method: 'cash',
      payee: plan.payee,
      note: 'Per the paper financial report.',
      idempotencyKey: `paper-expense-${plan.key}`,
    });
  }
  log(`  sample: recorded ${expensePlans.length} expenses`);

  // 9. Patronage distributed to members (presented separately from expenses).
  const patronagePlans = buildPatronage();
  for (let index = 0; index < patronagePlans.length; index++) {
    const plan = patronagePlans[index];
    await call<{ distribution: PatronageDistribution }>('POST', '/api/patronage', {
      memberId: memberIds[plan.memberIndex],
      amountPesos: plan.amountPesos,
      distributedOn: today,
      method: 'cash',
      note: 'Patronage share per the paper financial report.',
      idempotencyKey: `paper-patronage-${index + 1}`,
    });
  }
  log(`  sample: recorded ${patronagePlans.length} patronage distributions`);

  // 10. Deactivate members who left the purok (after their history is recorded).
  for (let index = 0; index < sampleMembers.length; index++) {
    const member = sampleMembers[index];
    if (member.status !== 'inactive') continue;
    await call<{ member: Member }>('PATCH', `/api/members/${memberIds[index]}`, {
      status: 'inactive',
    });
  }

  // 11. Read back the current-month report and confirm it matches the paper
  //     financial report to the exact centavo.
  const report = await call<ReportsResponse>(
    'GET',
    `/api/reports?from=${monthStart}&to=${today}`,
  );
  const st = report.statements;
  assertEqual('total income', st.income.totalIncomeCentavos, PAPER.totalIncomeCentavos);
  assertEqual('total expenses', st.expenses.totalCentavos, PAPER.totalExpensesCentavos);
  assertEqual(
    'patronage distributed',
    st.patronageDistributedCentavos,
    PAPER.patronageDistributedCentavos,
  );
  assertEqual(
    'surplus before patronage',
    st.surplusBeforePatronageCentavos,
    PAPER.surplusBeforePatronageCentavos,
  );
  assertEqual(
    'net result after distribution',
    st.netResultAfterDistributionCentavos,
    PAPER.netResultAfterDistributionCentavos,
  );
  assertEqual('cash on hand', st.position.cashOnHandCentavos, PAPER.cashOnHandCentavos);
  assertEqual(
    'collectibles and receivables',
    st.position.collectiblesAndReceivablesCentavos,
    PAPER.collectiblesCentavos,
  );
  assertEqual('total assets', st.position.totalAssetsCentavos, PAPER.totalAssetsCentavos);
  assertEqual(
    'beginning capital',
    st.position.beginningCapitalCentavos,
    PAPER.beginningCapitalCentavos,
  );
  assertEqual(
    'ending fund balance',
    st.position.endingFundBalanceCentavos,
    PAPER.totalAssetsCentavos,
  );
  assertEqual(
    'trial balance debits',
    st.trialBalance.totalDebitCentavos,
    PAPER.trialBalanceCentavos,
  );
  assertEqual(
    'trial balance credits',
    st.trialBalance.totalCreditCentavos,
    PAPER.trialBalanceCentavos,
  );
  if (!st.position.balanced || !st.trialBalance.balanced) {
    throw new Error('Sample data self-check failed: books are not balanced.');
  }

  return {
    skipped: false,
    members: sampleMembers.length,
    meetings: meetings.length,
    contributions: incomePlans.length,
    collectibles: collectiblePlans.length,
    expenses: expensePlans.length,
    patronageDistributions: patronagePlans.length,
    statement: {
      totalIncomeCentavos: st.income.totalIncomeCentavos,
      totalExpensesCentavos: st.expenses.totalCentavos,
      patronageDistributedCentavos: st.patronageDistributedCentavos,
      surplusBeforePatronageCentavos: st.surplusBeforePatronageCentavos,
      netResultAfterDistributionCentavos: st.netResultAfterDistributionCentavos,
      cashOnHandCentavos: st.position.cashOnHandCentavos,
      collectiblesAndReceivablesCentavos: st.position.collectiblesAndReceivablesCentavos,
      totalAssetsCentavos: st.position.totalAssetsCentavos,
      beginningCapitalCentavos: st.position.beginningCapitalCentavos,
      endingFundBalanceCentavos: st.position.endingFundBalanceCentavos,
      trialBalanceDebitCentavos: st.trialBalance.totalDebitCentavos,
      trialBalanceCreditCentavos: st.trialBalance.totalCreditCentavos,
      balanced: st.position.balanced && st.trialBalance.balanced,
    },
  };
}

/** Human-readable lines for the console (dev server and CLI). */
export function sampleSummaryLines(summary: SampleDataSummary): string[] {
  if (summary.skipped) return [summary.message ?? 'Sample data skipped.'];
  const lines = [
    `Sample data ready (aligned with paper financial report): ${summary.members} members, ${summary.meetings} meetings, ${summary.contributions} income receipts, ${summary.collectibles} collectibles, ${summary.expenses} expenses, ${summary.patronageDistributions} patronage distributions.`,
  ];
  if (summary.statement) {
    const s = summary.statement;
    lines.push(
      `Financial report check: income ${formatCentavos(s.totalIncomeCentavos)} | expenses ${formatCentavos(s.totalExpensesCentavos)} | patronage ${formatCentavos(s.patronageDistributedCentavos)} | net ${pesoText(s.netResultAfterDistributionCentavos)} | cash ${formatCentavos(s.cashOnHandCentavos)} | collectibles ${formatCentavos(s.collectiblesAndReceivablesCentavos)} | assets ${formatCentavos(s.totalAssetsCentavos)} | trial balance ${formatCentavos(s.trialBalanceDebitCentavos)} | books ${s.balanced ? 'balanced' : 'OUT OF BALANCE'}`,
    );
  }
  return lines;
}

/**
 * CLI: `npm run db:sample` (or `pnpm db:sample`).
 * Applies migrations, seeds the admin + settings, boots a temporary local API
 * server against DATABASE_URL and posts the sample records through it.
 */
async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Add it to .env or the environment.');
  }
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error(
      'ADMIN_EMAIL and ADMIN_PASSWORD must be set so the seeded treasurer can sign in.',
    );
  }
  process.env.SESSION_SECRET ||= 'sample-session-secret-0123456789abcdef';
  delete process.env.VERCEL;

  const { runMigrations } = await import('./migrate');
  const { runSeed } = await import('./seed');
  const { startTestServer } = await import('../scripts/server');
  const { closePool } = await import('../api/_lib/db');

  await runMigrations(databaseUrl);
  await runSeed(databaseUrl);

  const server = await startTestServer(0);
  try {
    const summary = await runSampleData(server.url, {
      email,
      password,
      log: (message) => console.log(message),
    });
    for (const line of sampleSummaryLines(summary)) console.log(line);
  } finally {
    await closePool().catch(() => {});
    await server.close().catch(() => {});
  }
}

const isDirect =
  !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirect) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
