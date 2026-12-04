// What the server says about a Linux account with a person's user name, for whoever approves a registration:
// the account's full name when there is one, "no Linux account" when there is none. Asked afresh each time.
import React, { useEffect, useState } from 'react';
import api from '../api/client';

// ids: MFF user ids -> { [id]: { username, status: 'found'|'none'|'unknown', account, full_name } }
// An id with no entry yet is still being checked; `enabled` false asks nothing (only approvers may ask).
export function useLinuxAccounts(ids, enabled = true) {
    const key = enabled ? ids.filter(Boolean).join(',') : '';
    const [result, setResult] = useState({ key: '', accounts: {} });
    useEffect(() => {
        if (!key) return undefined;
        let cancelled = false;
        const failed = () => Object.fromEntries(key.split(',').map((id) => [id, { status: 'unknown' }]));
        Promise.resolve(api.get(`/users/linux-accounts?ids=${key}`, { cache: false }))
            .then((res) => (res && res.data && res.data.accounts) || failed())
            .catch(failed)
            .then((accounts) => { if (!cancelled) setResult({ key, accounts }); });
        return () => { cancelled = true; };
    }, [key]);
    return result.accounts;
}

export function linuxAccountText(entry) {
    if (!entry) return 'Checking…';
    if (entry.status === 'none') return 'no Linux account';
    if (entry.status !== 'found') return 'could not check';
    const name = entry.full_name || 'account exists, no full name';
    // The server's own spelling, when it is not the MFF user name letter for letter.
    return entry.username && entry.account !== entry.username ? `${name} (account ${entry.account})` : name;
}

export default function LinuxAccountText({ entry }) {
    return <span style={entry && entry.status === 'none' ? { color: 'var(--danger)' } : undefined}>{linuxAccountText(entry)}</span>;
}
