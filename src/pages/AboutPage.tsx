import { Link } from 'react-router-dom';

const STEPS = [
  {
    title: 'Set up the fund',
    body: 'Treasurers and super admins save the fund rules in Settings — interest, penalties, dues, fees, and attendance — then record the opening balance.',
  },
  {
    title: 'Add members and meetings',
    body: 'Register each member, record meetings, and mark attendance as present, late, excused, or absent. New members need three qualifying meetings before borrowing.',
  },
  {
    title: 'Collect income',
    body: 'Record contributions, monthly dues, membership fees, and penalties. Unpaid charges stay listed as collectibles until settled.',
  },
  {
    title: 'Issue loans and payments',
    body: 'Eligible members can borrow within the maximum loan and available funds. Every payment is allocated penalty first, then interest, then principal, and produces a receipt.',
  },
  {
    title: 'Monitor and report',
    body: 'The dashboard shows cash, receivables, and net results at a glance. Reports provide financial statements, loan aging, member statements, and CSV downloads.',
  },
];

const FEATURES = [
  {
    icon: 'members',
    title: 'Members & attendance',
    body: 'Member records, meeting logs, and borrowing eligibility based on attendance rules.',
  },
  {
    icon: 'fund',
    title: 'Revolving fund',
    body: 'Contributions, donations, expenses, patronage, and opening balances in one cashbook.',
  },
  {
    icon: 'loans',
    title: 'Loans & payments',
    body: 'Flat-interest installment schedules, partial payments, receipts, and automatic overdue penalties.',
  },
  {
    icon: 'collectibles',
    title: 'Collectibles',
    body: 'Track membership fees, monthly dues, absence penalties, and other receivables per member.',
  },
  {
    icon: 'reports',
    title: 'Financial reports',
    body: 'Paper-aligned statements, trial balance, aging buckets, member statements, and CSV exports.',
  },
  {
    icon: 'audit',
    title: 'Audit trail',
    body: 'Every write is attributed to a staff account with before-and-after details for accountability.',
  },
] as const;

const ROLES = [
  {
    role: 'Super admin',
    tone: 'pill-teal',
    body: 'Full access to the fund, settings, and staff account management.',
  },
  {
    role: 'Treasurer',
    tone: 'pill-green',
    body: 'Manages contributions, expenses, loans, payments, collectibles, and fund settings.',
  },
  {
    role: 'Secretary',
    tone: 'pill-blue',
    body: 'Manages member records, meetings, and attendance entries.',
  },
  {
    role: 'President',
    tone: 'pill-amber',
    body: 'Files loan requests for members and reviews, approves, or rejects other officers’ requests.',
  },
  {
    role: 'Auditor',
    tone: 'pill-gray',
    body: 'Read-only access to records, reports, member statements, and the audit trail.',
  },
];

function AboutIcon({ name }: { name: (typeof FEATURES)[number]['icon'] }) {
  const props = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2.5,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  switch (name) {
    case 'members':
      return (
        <svg {...props}>
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3.5 20a5.5 5.5 0 0 1 11 0" />
          <circle cx="17" cy="9" r="2.4" />
          <path d="M16 14.5a4.5 4.5 0 0 1 4.5 5.5" />
        </svg>
      );
    case 'fund':
      return (
        <svg {...props}>
          <path d="M4 19V9M10 19V5M16 19v-7M22 19H2" />
        </svg>
      );
    case 'loans':
      return (
        <svg {...props}>
          <rect x="3" y="6" width="18" height="13" rx="2" />
          <path d="M3 10h18" />
          <circle cx="16.5" cy="14.5" r="1" />
        </svg>
      );
    case 'collectibles':
      return (
        <svg {...props}>
          <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
          <path d="M9 8h6M9 12h6M9 16h4" />
        </svg>
      );
    case 'reports':
      return (
        <svg {...props}>
          <path d="M6 3h9l5 5v13H6z" />
          <path d="M14 3v5h5" />
          <path d="M9 13h6M9 17h6" />
        </svg>
      );
    case 'audit':
      return (
        <svg {...props}>
          <path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
  }
}

export default function AboutPage() {
  return (
    <div className="page about-page">
      <section className="card about-hero" aria-labelledby="about-title">
        <div className="about-logo about-reveal about-reveal-1">
          <img
            src="/hiusafund-logo.png"
            alt="Hiusa Fund — Hiusa sa pag-uswag"
            width={230}
            height={230}
          />
        </div>
        <div className="about-hero-copy about-reveal about-reveal-2">
          <span className="about-eyebrow">Purok livelihood fund</span>
          <h1 id="about-title">HiusaFund</h1>
          <p className="about-tagline">Hiusa sa pag-uswag</p>
          <p className="about-lead">
            A transparent, community-run revolving fund for purok members — keeping every
            contribution, loan, payment, and peso in one shared ledger.
          </p>
          <ul className="about-meta" aria-label="At a glance">
            <li className="pill pill-teal">Community fund</li>
            <li className="pill pill-blue">Role-based access</li>
            <li className="pill pill-green">Installable PWA</li>
          </ul>
        </div>
        <div className="about-actions about-reveal about-reveal-3">
          <Link className="btn btn-primary" to="/">
            Go to Dashboard
          </Link>
          <Link className="btn btn-ghost" to="/settings">
            Open Settings
          </Link>
        </div>
      </section>

      <section className="card about-section about-reveal about-reveal-4" aria-labelledby="purpose-heading">
        <div className="about-section-head">
          <h2 id="purpose-heading">Purpose</h2>
          <span className="card-meta">Why HiusaFund exists</span>
        </div>
        <div className="about-purpose">
          <p>
            HiusaFund helps a purok manage its livelihood fund fairly and openly. Members pool
            contributions and dues, borrow from the revolving fund for small businesses and family
            needs, and repay with simple flat interest.
          </p>
          <p>
            Every transaction is posted to a double-entry ledger, so officers and auditors can see
            exactly where the money came from and where it went. Built-in rules handle attendance,
            fees, and penalties consistently, while reports keep members informed.
          </p>
        </div>
      </section>

      <section className="card about-section about-reveal about-reveal-5" aria-labelledby="howto-heading">
        <div className="about-section-head">
          <h2 id="howto-heading">How to use</h2>
          <span className="card-meta">Five everyday steps</span>
        </div>
        <ol className="about-steps">
          {STEPS.map((step, index) => (
            <li key={step.title} className="about-step">
              <span className="about-step-no" aria-hidden>
                {index + 1}
              </span>
              <div className="about-step-copy">
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="card about-section about-reveal about-reveal-6" aria-labelledby="features-heading">
        <div className="about-section-head">
          <h2 id="features-heading">Key features</h2>
          <span className="card-meta">Everything in one place</span>
        </div>
        <div className="about-features">
          {FEATURES.map((feature) => (
            <article key={feature.title} className="about-feature">
              <span className="about-feature-icon">
                <AboutIcon name={feature.icon} />
              </span>
              <div>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="card about-section about-reveal about-reveal-6" aria-labelledby="roles-heading">
        <div className="about-section-head">
          <h2 id="roles-heading">Who does what</h2>
          <span className="card-meta">Staff roles</span>
        </div>
        <div className="about-roles">
          {ROLES.map((item) => (
            <article key={item.role} className="about-role">
              <span className={`pill ${item.tone}`}>{item.role}</span>
              <p>{item.body}</p>
            </article>
          ))}
        </div>
      </section>

      <p className="about-note">
        Current interest, dues, and penalty rates are always shown in Settings. Sign-in is for
        staff only — members can ask the treasurer for their loan and payment records.
      </p>
    </div>
  );
}
