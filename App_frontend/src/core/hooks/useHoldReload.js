// useHoldReload(active, reason): while `active`, the page does not reload by itself after an update (appUpdate.js).
// For work a reload would lose and page state does not keep: files chosen but not sent, an upload sent without
// coreApi, a live session, a one-time code being typed. The person is shown the reason and can still reload.
import { useEffect } from 'react';
import { holdReload } from '../appUpdate';

export function useHoldReload(active, reason) {
  useEffect(() => (active ? holdReload(reason) : undefined), [active, reason]);
}

export default useHoldReload;
