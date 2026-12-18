import React, { useEffect, useState } from 'react';
import api from '../api/client';

// A program that runs on the server (CCP4 Cloud, cryoSPARC ...), shown full page in a frame and already signed in with
// the person's MFF sign-in. The module's backend made it with coreApi.createEmbeddedApp; this asks it for a one-use
// ticket and opens the address it answers with (on core's apps address). Nothing is typed by the person.
//   ticketPath: the module's ticket route, "/<module mount path><path>-ticket" (embedded.ticketPath of the backend part,
//               after the module's mount path), for example "/ccp4cloud/app-ticket"
//   to:         an address inside the program to open (default its start page), for example "/projects"
//   title:      the frame's title for screen readers (default "Embedded program")
//   offset:     pixels above the frame taken by the page around it (default 120); the frame fills the rest of the window
export default function EmbeddedApp({ ticketPath, to, title = 'Embedded program', offset = 120 }) {
    const [state, setState] = useState({ loading: true, url: '', error: '' });
    useEffect(() => {
        let alive = true;
        setState({ loading: true, url: '', error: '' });
        api.post(ticketPath, to ? { to } : {})
            .then((res) => { if (alive) setState({ loading: false, url: res.data.url, error: '' }); })
            .catch((err) => {
                if (alive) setState({ loading: false, url: '', error: (err.response && err.response.data && err.response.data.error) || 'The program could not be opened.' });
            });
        return () => { alive = false; };
    }, [ticketPath, to]);
    if (state.loading) return <div className="mff-loading">Opening {title}...</div>;
    if (state.error) return <div className="mff-error" role="alert">{state.error}</div>;
    return (
        <iframe
            title={title}
            src={state.url}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock"
            style={{ display: 'block', width: '100%', height: `calc(100vh - ${Number(offset) || 0}px)`, minHeight: 480, border: 0 }}
        />
    );
}
