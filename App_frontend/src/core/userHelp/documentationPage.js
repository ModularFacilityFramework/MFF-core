// The Help & documentation page (module `help`): its address, and whether this person has it.
import { useEffect, useState } from 'react';
import { getModules, onModulesChanged } from '../config/modules';
import { getMenuPages, isPageAllowed } from '../moduleSlots';

const READER = { module: 'help', path: '/help' };

/** The address of this help on the Help & documentation page. */
export const documentationPath = ({ module, page, anchor }) =>
  `${READER.path}?doc=${encodeURIComponent(module)}${page ? `/${encodeURIComponent(page)}` : ''}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;

/** The address of a facility wiki page that is not MFF help, on the same page. */
export const wikiPath = (title, anchor) => `${READER.path}?wiki=${encodeURIComponent(title)}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;

// true when this person has that page: the module `help` is theirs and it has registered a page at /help
export function useDocumentationPage() {
  const [there, setThere] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => Promise.resolve()
      .then(() => getModules())
      .then((list) => {
        const mod = (Array.isArray(list) ? list : []).find((m) => m.id === READER.module);
        if (live) setThere(!!mod && getMenuPages().some((p) => p.moduleId === READER.module && p.path === READER.path && isPageAllowed(mod, p.pageKey)));
      })
      .catch(() => {});
    load();
    const off = typeof onModulesChanged === 'function' ? onModulesChanged(load) : undefined;
    return () => { live = false; if (off) off(); };
  }, []);
  return there;
}
