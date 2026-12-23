export const LOAD_REQUESTS_CHANGED_EVENT = 'hiusa:load-requests-changed';

/** Ask the sidebar badge and any open Load Requests page to refresh from the server. */
export function notifyLoadRequestsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOAD_REQUESTS_CHANGED_EVENT));
  }
}
