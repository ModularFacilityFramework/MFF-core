// A parent module's page with its parts: a row of sub-tabs (the parent's own content first, then the parts' pages), and
// under it the one chosen. The choice is kept per user (page state "core.parts.<parent id>"); ?part=<key> in the
// address opens a given one. Rules: moduleParts.js.
import React, { useEffect } from 'react';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { usePageState } from '../hooks/usePageState';
import { setActivePart } from '../activePart';
import { useShell } from './shellContext';
import styles from '../styles/AppLayout.module.css';
import { HelpTabButton, HelpTabView, useHelpModule } from '../userHelp/HelpTab';

const OWN = 'own';

// helpPageKey: on a menu page (no Dashboard row above) the sub-tab row ends with the Help tab.
export default function HostWithParts({ group, component: Own, userData, helpPageKey }) {
    // a menu page gets no props: the signed-in user then comes from the shell
    const outlet = useOutletContext();
    const who = userData || (outlet && outlet.userData);
    const { parentId, label, parts, host } = group;
    const shell = useShell();
    const [saved, setSaved] = usePageState(`core.parts.${parentId}`, OWN, (v) => typeof v === 'string');
    const [searchParams, setSearchParams] = useSearchParams();
    // a part that is gone (removed, no longer granted) shows the parent's own content; the saved choice is kept
    const asked = searchParams.get('part');
    const wanted = asked || saved;
    const part = parts.find((p) => p.key === wanted) || null;
    const help = useHelpModule(parentId);
    const [helpOpen, setHelpOpen] = usePageState(`core.help.page:${parentId}:${helpPageKey || ''}`, false, (v) => typeof v === 'boolean');
    const showHelp = !!helpPageKey && help.hasHelp && helpOpen;

    useEffect(() => {
        if (!asked || searchParams.get('tab')) return;      // Dashboard consumes ?tab= first
        setSaved(asked);
        setHelpOpen(false);
        const rest = new URLSearchParams(searchParams);
        rest.delete('part');
        setSearchParams(rest, { replace: true });
    }, [asked, searchParams, setSearchParams, setSaved, setHelpOpen]);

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
                        <button type="button" role="tab" aria-selected={on && !showHelp} key={p.key} className={`${styles.partTab} ${on ? styles.partTabOn : ''}`}
                            onClick={() => { setSaved(p.key); if (helpOpen) setHelpOpen(false); }}>
                            {p.label}
                        </button>
                    );
                })}
                {helpPageKey && help.hasHelp && <HelpTabButton on={showHelp} onClick={() => setHelpOpen(true)} />}
            </div>
            <div className={`${styles.partBody} ${fill ? styles.hostFill : ''} ${showHelp ? styles.hidden : ''}`}>
                <Shown key={part ? part.key : OWN} userData={who} />
            </div>
            {showHelp && <HelpTabView key={help.module} module={help.module} pages={[help.entryKey, helpPageKey]} />}
        </div>
    );
}
