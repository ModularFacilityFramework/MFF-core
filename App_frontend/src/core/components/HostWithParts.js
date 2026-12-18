// A parent module's page with its parts: a row of sub-tabs (the parent's own content first, then the parts' pages), and
// under it the one chosen. The choice is kept per user (page state "core.parts.<parent id>"); ?part=<key> in the
// address opens a given one. Rules: moduleParts.js.
import React, { useEffect } from 'react';
import { useLocation, useOutletContext, useSearchParams } from 'react-router-dom';
import { usePageState } from '../hooks/usePageState';
import { setActivePart } from '../activePart';
import { useShell } from './shellContext';
import styles from '../styles/AppLayout.module.css';

const OWN = 'own';

export default function HostWithParts({ group, component: Own, userData }) {
    // without the prop, the signed-in user comes from the shell
    const outlet = useOutletContext();
    const { pathname } = useLocation();
    const who = userData || (outlet && outlet.userData);
    const { parentId, label, parts, host } = group;
    const shell = useShell();
    const [saved, setSaved] = usePageState(`core.parts.${parentId}`, OWN, (v) => typeof v === 'string');
    const [searchParams, setSearchParams] = useSearchParams();
    // a part that is gone (removed, no longer granted) shows the parent's own content; the saved choice is kept
    const asked = searchParams.get('part');
    const wanted = asked || saved;
    const part = parts.find((p) => p.key === wanted) || null;
    useEffect(() => {
        if (!asked || (pathname === '/dashboard' && searchParams.get('tab'))) return;      // Dashboard consumes ?tab= first
        setSaved(asked);
        const rest = new URLSearchParams(searchParams);
        rest.delete('part');
        setSearchParams(rest, { replace: true });
    }, [asked, pathname, searchParams, setSearchParams, setSaved]);

    useEffect(() => {
        setActivePart(part ? { parentId, hostKey: host.key, part } : null);
    }, [parentId, host.key, part]);
    useEffect(() => () => setActivePart(null), []);

    const fill = !!(part && part.viewer);
    const Shown = part ? part.component : Own;
    return (
        <div className={`${styles.host} ${fill ? styles.hostFill : ''}`} data-testid="host-with-parts">
            <div className={`${styles.partRow} ${shell.focus ? styles.hidden : ''}`} role="tablist" aria-label={`Parts of ${label}`}>
                {[{ key: OWN, label }, ...parts].map((p) => {
                    const on = p.key === (part ? part.key : OWN);
                    return (
                        <button type="button" role="tab" aria-selected={on} key={p.key} className={`mff-tab ${styles.partTab} ${on ? styles.partTabOn : ''}`}
                            onClick={() => setSaved(p.key)}>
                            {p.label}
                        </button>
                    );
                })}
            </div>
            <div className={`${styles.partBody} ${fill ? styles.hostFill : ''}`}>
                <Shown key={part ? part.key : OWN} userData={who} />
            </div>
        </div>
    );
}
