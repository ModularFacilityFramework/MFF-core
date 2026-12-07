// Docking the help panel: while it is open the whole app is made narrower by the panel's width and the panel stands in
// the room left over, so it never covers anything. `body` is what shrinks (helpDock.css): it is then what every
// position:fixed element is measured from - dialogs, pop-ups and a module's own full-page viewers included - so they
// shrink with it. The app scrolls inside #root meanwhile, because a fixed element inside a scrolling `body` would scroll
// away with it.
import './helpDock.css';

export const DOCKED_CLASS = 'mff-help-docked';
export const MIN_WIDTH = 260;
export const DEFAULT_WIDTH = 380;
const APP_MIN = 360;       // what a wide enough window always leaves the app
const NARROW = 620;        // below this the window is shared half and half

let docked = 0;

/** The width the app has: the window's, less the docked panel. For placing pop-ups. */
export const appWidth = () => window.innerWidth - docked;

export const maxWidth = (viewport) => (viewport < NARROW ? Math.floor(viewport / 2) : viewport - APP_MIN);

export function fitWidth(wanted, viewport) {
  const max = maxWidth(viewport);
  return Math.round(Math.max(Math.min(MIN_WIDTH, max), Math.min(wanted, max)));
}

const scroller = () => document.getElementById('root');

export function dock(width) {
  const html = document.documentElement;
  const first = !html.classList.contains(DOCKED_CLASS);
  const at = first ? window.scrollY : 0;
  docked = width;
  html.style.setProperty('--help-dock-width', `${width}px`);
  html.classList.add(DOCKED_CLASS);
  if (at && scroller()) scroller().scrollTop = at;     // stay where the reader was
}

export function undock() {
  const html = document.documentElement;
  const at = (scroller() && scroller().scrollTop) || 0;
  docked = 0;
  html.classList.remove(DOCKED_CLASS);
  html.style.removeProperty('--help-dock-width');
  if (at) window.scrollTo(0, at);
}
