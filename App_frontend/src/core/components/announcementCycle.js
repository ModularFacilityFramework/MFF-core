// Pure rules for the header announcement banner (AnnouncementBanner.js), kept apart so they can be tested.

// Each announcement stays in the header pill this long before the next one (when there is more than one).
export const SHOW_SECONDS = 10;

// (Not used by the header any more - the pill is static text now - kept for the older scrolling rule.)
// The banner scrolls at this speed, whatever the text length: a long text takes longer to cross, a short one
// does not crawl. Never faster than MIN_SECONDS so a very short text is still readable.
export const SPEED_PX_PER_SECOND = 70;
export const MIN_SECONDS = 8;

// Seconds for one pass: the text enters at the right edge and leaves fully past the left edge.
export function durationSeconds(containerWidth, textWidth) {
  const distance = Math.max(0, containerWidth) + Math.max(0, textWidth);
  return Math.max(MIN_SECONDS, Math.round((distance / SPEED_PX_PER_SECOND) * 10) / 10);
}

// After a pass ends: the next announcement, wrapping to the first after the last - forever. With only one
// announcement it is the same one again (the caller restarts it via a new key), so it never stops.
export function nextIndex(index, length) {
  return length > 0 ? (index + 1) % length : 0;
}

// The list was re-fetched (a new, edited or removed announcement). Keep showing the announcement that is on
// screen if it is still there (its position may have moved); if it is gone, carry on from the same position
// (clamped), so the cycle neither stops nor jumps back to the start for no reason.
export function indexAfterRefresh(previousList, previousIndex, nextList) {
  if (!nextList.length) return 0;
  const shown = previousList && previousList[previousIndex];
  if (shown) {
    const at = nextList.findIndex((a) => a.id === shown.id);
    if (at >= 0) return at;
  }
  return Math.min(previousIndex, nextList.length - 1);
}
