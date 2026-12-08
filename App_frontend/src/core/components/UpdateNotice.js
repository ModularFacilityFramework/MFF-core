// Starts the watch for a new version (appUpdate.js). Shows nothing: an old page reloads by itself.
import { useEffect } from 'react';
import { startUpdateWatcher } from '../appUpdate';

export default function UpdateNotice() {
    useEffect(() => startUpdateWatcher(), []);
    return null;
}
