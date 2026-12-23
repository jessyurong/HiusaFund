// Display formatters — all calendar rendering pinned to Asia/Manila.

const dateFmt = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

const dateTimeFmt = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** 'YYYY-MM-DD' → 'Dec 22, 2026' (Manila). */
export function formatDate(iso: string): string {
  if (!iso) return '—';
  return dateFmt.format(new Date(`${iso}T00:00:00Z`));
}

/** ISO timestamp → 'Dec 22, 2026, 3:04 PM' (Manila). */
export function formatDateTime(iso: string | Date): string {
  return dateTimeFmt.format(new Date(iso));
}

const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.logout': 'Signed out',
  'auth.login_failed': 'Failed sign-in attempt',
  'member.create': 'Added member',
  'member.update': 'Edited member',
  'member.deactivate': 'Deactivated member',
  'member.reactivate': 'Reactivated member',
  'loan.create': 'Issued loan',
  'payment.create': 'Recorded payment',
  'contribution.create': 'Added funds',
  'expense.create': 'Recorded expense',
  'patronage.create': 'Distributed patronage',
  'collectible.create': 'Charged collectible',
  'collectible.payment': 'Collected payment',
  'fund.opening': 'Recorded opening balance',
  'meeting.create': 'Recorded meeting',
  'meeting.update': 'Edited meeting attendance',
  'settings.create': 'Updated settings',
  'user.create': 'Created staff account',
  'user.update': 'Edited staff account',
  'user.reset_password': 'Reset account password',
  'user.activate': 'Activated staff account',
  'user.deactivate': 'Deactivated staff account',
  'loan_request.create': 'Filed loan request',
  'loan_request.approve': 'Approved loan request',
  'loan_request.reject': 'Rejected loan request',
  // Audit history written before load requests became loan requests.
  'load_request.create': 'Filed load request',
  'load_request.approve': 'Approved load request',
  'load_request.reject': 'Rejected load request',
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export function actionTone(action: string): string {
  if (
    action.endsWith('.create') ||
    action === 'collectible.payment' ||
    action === 'fund.opening' ||
    action === 'user.activate'
  ) {
    return 'badge-green';
  }
  if (action.endsWith('.reject')) return 'badge-red';
  if (action.endsWith('.deactivate') || action === 'user.reset_password') return 'badge-amber';
  if (action === 'auth.login_failed') return 'badge-red';
  if (action === 'loan_request.approve' || action === 'load_request.approve') return 'badge-green';
  if (action.endsWith('.update') || action.endsWith('.reactivate')) return 'badge-blue';
  return 'badge-gray';
}
