export const LOAN_REQUESTS_CHANGED_EVENT = 'hiusa:loan-requests-changed';

/** Ask the sidebar badge and any open Loan Requests page to refresh from the server. */
export function notifyLoanRequestsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOAN_REQUESTS_CHANGED_EVENT));
  }
}
