// coreApi.ui.HelpIcon and coreApi.ui.HelpTip.
//   <HelpIcon module="lab" page="benches" anchor="booking" />      a "?" next to a title or heading
//   <HelpTip module="lab" tab="benches" tipKey="bench_id">Bench</HelpTip>   a hover tip from tips.md
// Both show nothing of their own where there is no help (yet), so a page can place them before the text is written.
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { openHelp, useModuleHelp } from './helpStore';
import { appWidth } from './helpDock';
import { openRequest } from '../components/requestStore';
import styles from './help.module.css';

const lower = (v) => String(v || '').toLowerCase();

export function HelpIcon({ module, page, anchor, label }) {
  const { data } = useModuleHelp(module);
  const found = data && data.pages.find((p) => p.page === lower(page || 'overview'));
  if (!found) return null;
  const section = anchor && found.anchors.find((a) => a.id === anchor);
  const name = `Help: ${label || (section ? section.title : found.title)}`;
  // A page's own "?" (not one that points at a section) is preceded by "Request a feature or change": the user's order, so
  // every page of core and of every module has it with no change of its own.
  return (
    <>
      {!anchor && (
        <button type="button" className={styles.request} title="Tell us what you would like added or changed" aria-label="Request a feature or change"
          onClick={(e) => { e.stopPropagation(); e.preventDefault(); openRequest(); }}>
          Request a feature or change
        </button>
      )}
      <button type="button" className={styles.icon} title={name} aria-label={name}
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); openHelp(module, found.page, anchor); }}>
        ?
      </button>
    </>
  );
}

const own = (object, key) => (object && Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);

export function HelpTip({ module, tab, tipKey, anchor, children }) {
  const { data } = useModuleHelp(module);
  const group = (name) => own(data && data.tips, lower(name));
  const tip = own(group(tab), tipKey) || own(group('common'), tipKey);
  const page = data && data.pages.find((p) => p.page === lower(tab));
  const [place, setPlace] = useState(null);
  const anchorRef = useRef(null);
  const timer = useRef(null);
  const id = useId();

  const hold = () => clearTimeout(timer.current);
  const show = () => {
    hold();
    const el = anchorRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const width = 260;
    const left = Math.max(8, Math.min(box.left, appWidth() - width - 8));
    // below, or above when there is no room below
    const below = box.bottom + 120 < window.innerHeight;
    setPlace({ left, width, ...(below ? { top: box.bottom + 4 } : { bottom: window.innerHeight - box.top + 4 }) });
  };
  // a moment's grace, so the pointer can cross to "More"
  const leave = () => { hold(); timer.current = setTimeout(() => setPlace(null), 200); };
  const close = () => { hold(); setPlace(null); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!place) return undefined;
    const away = () => { clearTimeout(timer.current); setPlace(null); };
    window.addEventListener('scroll', away, true);
    return () => window.removeEventListener('scroll', away, true);
  }, [place]);

  if (!tip) return children || null;
  return (
    <span ref={anchorRef} className={children ? styles.tipped : styles.tipMark} onMouseEnter={show} onMouseLeave={leave} onFocus={show} onBlur={leave}
      onKeyDown={(e) => { if (e.key === 'Escape' && place) { e.stopPropagation(); close(); } }}
      tabIndex={0} aria-describedby={place ? id : undefined} aria-label={children ? undefined : tip.text}>
      {children || 'i'}
      {place && createPortal(
        <span id={id} role="tooltip" className={styles.tip} style={place} onMouseEnter={hold} onMouseLeave={leave}
          onClick={(e) => e.stopPropagation()}>
          {tip.text}
          {tip.staff && <span className={styles.staffTag}>Staff only</span>}
          {page && (
            <button type="button" className={styles.link}
              onClick={(e) => { e.stopPropagation(); close(); openHelp(module, page.page, anchor); }}
              onFocus={hold}>More</button>
          )}
        </span>,
        document.body
      )}
    </span>
  );
}

export default HelpIcon;
