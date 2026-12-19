import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from './api/client';
import { errorBox } from './components/plainStyles';

// The page a person lands on when they start a program that MFF shows (for example CCP4 Cloud) from their own
// computer, through a local proxy such as CCP4 10's ccp4cloud-remote. It is a protected page: a person who is not signed
// in to MFF gets the normal sign-in (two-step code included) and comes back here. Signed in, it asks the server for the
// one-time address on their local proxy and goes there, in this same tab.
//   /open-app?module=<module id>&return=<http://localhost:PORT>
function OpenApp() {
    const [params] = useSearchParams();
    const moduleId = params.get('module') || '';
    const back = params.get('return') || '';
    const [error, setError] = useState('');

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await api.post('/open-app', { module: moduleId, return: back });
                if (!cancelled && res.data && typeof res.data.url === 'string') window.location.replace(res.data.url);
            } catch (err) {
                if (cancelled) return;
                const status = err.response && err.response.status;
                setError(status === 404
                    ? 'This program is not available to you here. Ask an administrator if you need it.'
                    : (err.response && err.response.data && err.response.data.error) || 'The program could not be opened.');
            }
        })();
        return () => { cancelled = true; };
    }, [moduleId, back]);

    return (
        <div style={{ margin: '100px auto', maxWidth: '480px', textAlign: 'center', color: 'var(--ink)' }}>
            {error ? <div role="alert" style={errorBox}>{error}</div> : <p>Opening the program on your computer...</p>}
        </div>
    );
}

export default OpenApp;
