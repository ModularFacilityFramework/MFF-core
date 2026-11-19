// true while GET /api/modules cannot be reached (backend restarting, network down) and core keeps retrying.
// Use it to say "Can't reach the server - retrying..." instead of treating the missing list as "no modules".
import { useEffect, useState } from 'react';
import { getModulesStatus, onModulesStatusChanged } from '../config/modules';

export function useModulesUnreachable() {
  const [unreachable, setUnreachable] = useState(getModulesStatus().unreachable);
  useEffect(() => {
    const sync = () => setUnreachable(getModulesStatus().unreachable);
    sync();
    return onModulesStatusChanged(sync);
  }, []);
  return unreachable;
}

export default useModulesUnreachable;
