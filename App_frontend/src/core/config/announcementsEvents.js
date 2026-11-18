// The header banner (components/Layout.js) and the announcements admin tab (AnnouncementsTab.js) are separate
// parts of the page: when an announcement is created, edited, suspended or deleted the tab calls
// announcementsChanged() and the banner re-fetches the list, so the change shows without a page reload.
const EVENT = 'app:announcements-changed';

export function announcementsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

// Returns the unsubscribe function.
export function onAnnouncementsChanged(callback) {
  window.addEventListener(EVENT, callback);
  return () => window.removeEventListener(EVENT, callback);
}

// Minimum time between two refetches caused by the browser window regaining focus.
export const FOCUS_REFETCH_MIN_MS = 60 * 1000;
