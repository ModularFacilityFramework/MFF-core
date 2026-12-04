// Which part (a child module's page, shown inside its parent's) is open right now. HostWithParts publishes it; the shell
// (Layout.js: Focus mode, viewer padding) and the left menu (highlight) read it. null = the parent's own content.
import { useEffect, useState } from 'react';

let current = null;                 // { parentId, hostKey, part }
const listeners = new Set();

export function setActivePart(next) {
  const value = next || null;
  if ((value && value.part.key) === (current && current.part.key) && (value && value.hostKey) === (current && current.hostKey)) return;
  current = value;
  listeners.forEach((fn) => fn());
}

export function useActivePart() {
  const [value, setValue] = useState(current);
  useEffect(() => {
    const sync = () => setValue(current);
    sync();
    listeners.add(sync);
    return () => { listeners.delete(sync); };
  }, []);
  return value;
}
