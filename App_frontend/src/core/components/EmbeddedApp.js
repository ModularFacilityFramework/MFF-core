import React, { useEffect, useRef, useState } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';

// The address INSIDE the program that a path reported by its page names ('' for its start page), or null when it is not one: the part under the
// program's base path, without "#...", never core's own "/__mff/" addresses, a plain path only.
export function insideOf(path, base) {
    if (typeof path !== 'string') return null;
    let rest = path.split('#')[0];
    if (base) {
        if (!rest.startsWith(base)) return null;
        rest = rest.slice(base.length);
        if (rest !== '' && !rest.startsWith('/') && !rest.startsWith('?')) return null;
    }
    if (!rest.startsWith('/')) rest = `/${rest}`;
    if (rest.length > 2000 || rest.startsWith('//') || rest.startsWith('/__mff/') || /[\\\s]/.test(rest)) return null;
    return rest === '/' ? '' : rest;
}

// A program that runs on the server (CCP4 Cloud, cryoSPARC ...), shown full page in a frame and already signed in with
// the person's MFF sign-in. The module's backend made it with coreApi.createEmbeddedApp; this asks it for a one-use
// ticket and opens the address it answers with (a path on this site: the program is served by MFF itself, under the
// module's own path). Nothing is typed by the person.
// Where the person was in the program is kept per user (page state "core.embedded.<ticketPath>"): the program's pages
// tell this page their address (a small script core puts in them) and the next ticket opens the program there.
//   ticketPath: the module's ticket route, "/<module mount path><path>-ticket" (embedded.ticketPath of the backend part,
//               after the module's mount path), for example "/ccp4cloud/app-ticket"
//   to:         an address inside the program to open instead of where the person was, for example "/projects"
//   title:      the frame's title for screen readers (default "Embedded program")
//   allow:      the frame's permissions (default lets the program be cross-origin isolated, for SharedArrayBuffer, and use
//               full screen and the clipboard)
//   offset:     pixels above the frame taken by the page around it (default 120); the frame fills the rest of the window
export default function EmbeddedApp({ ticketPath, to, title = 'Embedded program', offset = 120, allow = 'cross-origin-isolated; fullscreen; clipboard-read; clipboard-write' }) {
    const [saved, setSaved] = usePageState(`core.embedded.${ticketPath}`, '', (v) => typeof v === 'string' && v.length <= 2000);
    const [start] = useState(() => to || saved || '');      // read once: moving inside the program must not reload it
    const [state, setState] = useState({ loading: true, url: '', base: '', error: '' });
    const frame = useRef(null);

    useEffect(() => {
        let alive = true;
        setState({ loading: true, url: '', base: '', error: '' });
        const ask = (where) => api.post(ticketPath, where ? { to: where } : {});
        // an address kept from before that the program no longer accepts is forgotten, and the program opens at its start
        ask(start)
            .catch((err) => {
                if (start && err.response && err.response.status === 400) { setSaved(''); return ask(''); }
                throw err;
            })
            .then((res) => { if (alive) setState({ loading: false, url: res.data.url, base: res.data.base || '', error: '' }); })
            .catch((err) => {
                if (alive) setState({ loading: false, url: '', base: '', error: (err.response && err.response.data && err.response.data.error) || 'The program could not be opened.' });
            });
        return () => { alive = false; };
    }, [ticketPath, start, setSaved]);

    useEffect(() => {
        if (!state.url) return undefined;
        let origin = '';
        try { origin = new URL(state.url, window.location.href).origin; } catch (_) { return undefined; }
        const heard = (event) => {
            if (event.origin !== origin || !frame.current || event.source !== frame.current.contentWindow) return;
            const data = event.data;
            if (!data || data.mffEmbed !== 'location') return;
            const inside = insideOf(data.path, state.base);
            if (inside !== null) setSaved(inside);
        };
        window.addEventListener('message', heard);
        return () => window.removeEventListener('message', heard);
    }, [state.url, state.base, setSaved]);

    if (state.loading) return <div className="mff-loading">Opening {title}...</div>;
    if (state.error) return <div className="mff-error" role="alert">{state.error}</div>;
    return (
        <iframe
            ref={frame}
            title={title}
            src={state.url}
            allow={allow}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock"
            style={{ display: 'block', width: '100%', height: `calc(100vh - ${Number(offset) || 0}px)`, minHeight: 480, border: 0 }}
        />
    );
}
