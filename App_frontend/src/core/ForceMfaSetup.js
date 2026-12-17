import React, { useState } from 'react';
import api from './api/client';
import { useAuth } from './context/AuthContext';
import { useHoldReload } from './hooks/useHoldReload';

// Blocks access to every protected route until the current user has MFA enabled.
// Rendered by ProtectedRoute in place of the requested page whenever
// userData.user.totp_enabled is falsy — see ProtectedRoute.js.
function ForceMfaSetup({ onLogout }) {
    const { refreshProfile } = useAuth();
    const [step, setStep] = useState('intro'); // 'intro' | 'qr' | 'recovery'
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [qr, setQr] = useState('');
    const [secret, setSecret] = useState('');
    const [code, setCode] = useState('');
    const [recoveryCodes, setRecoveryCodes] = useState([]);
    const [codesCopied, setCodesCopied] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    useHoldReload(step !== 'intro', 'two-step sign-in is being set up');

    const startSetup = async () => {
        setError(''); setLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/init');
            if (res.data?.success) { setQr(res.data.qr); setSecret(res.data.secret); setStep('qr'); }
            else setError(res.data?.message || 'Failed to initialise MFA setup');
        } catch (err) { setError(err.response?.data?.message || 'Failed to initialise MFA setup'); }
        finally { setLoading(false); }
    };

    const confirmSetup = async (e) => {
        e.preventDefault();
        setError(''); setLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/confirm', { code: code.trim() });
            if (res.data?.success) { setRecoveryCodes(res.data.recoveryCodes); setStep('recovery'); }
            else setError(res.data?.message || 'Invalid code');
        } catch (err) { setError(err.response?.data?.message || 'Invalid code'); }
        finally { setLoading(false); }
    };

    const finish = async () => {
        setRefreshing(true);
        try {
            await refreshProfile();
        } finally {
            setRefreshing(false);
        }
    };

    return (
        <div style={{ maxWidth: '480px', margin: '60px auto', padding: '0 20px' }}>
            <div style={{ border: '1px solid var(--line)', borderRadius: '8px', padding: '30px', backgroundColor: 'var(--surface)' }}>
                <h2 style={{ marginTop: 0, textAlign: 'center' }}>🔒 Set up two-factor authentication</h2>
                <p style={{ color: 'var(--ink-muted)', textAlign: 'center', fontSize: '14px' }}>
                    MFA is required on this account before you can continue.
                </p>

                {error && <div style={{ color: 'var(--danger)', marginBottom: '12px', fontSize: '14px' }}>{error}</div>}

                {step === 'intro' && (
                    <div style={{ textAlign: 'center' }}>
                        <button onClick={startSetup} disabled={loading}
                            style={{ padding: '10px 24px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '14px' }}>
                            {loading ? 'Loading...' : 'Set up MFA'}
                        </button>
                    </div>
                )}

                {step === 'qr' && (
                    <div>
                        <p style={{ fontSize: '14px', color: 'var(--ink-muted)' }}>Scan this code with an authenticator app, then enter the 6-digit code it shows to confirm.</p>
                        <div style={{ textAlign: 'center', margin: '16px 0' }}>
                            <img src={qr} alt="TOTP QR Code" style={{ width: '180px', height: '180px', border: '3px solid var(--brand)', borderRadius: '6px' }} />
                        </div>
                        <details style={{ marginBottom: '16px', fontSize: '13px', color: 'var(--ink-muted)' }}>
                            <summary style={{ cursor: 'pointer' }}>Can't scan? Enter manually</summary>
                            <div style={{ marginTop: '8px', padding: '10px', backgroundColor: 'var(--surface-alt)', borderRadius: '4px', fontFamily: 'monospace', wordBreak: 'break-all' }}>{secret}</div>
                        </details>
                        <form onSubmit={confirmSetup}>
                            <input type="text" inputMode="numeric" placeholder="6-digit code" value={code} onChange={e => setCode(e.target.value)} maxLength={8}
                                style={{ width: '100%', padding: '10px', fontSize: '20px', textAlign: 'center', letterSpacing: '6px', marginBottom: '12px', boxSizing: 'border-box' }}
                                autoFocus disabled={loading} />
                            <button type="submit" disabled={loading}
                                style={{ width: '100%', padding: '10px', backgroundColor: 'var(--status-ok)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
                                {loading ? 'Verifying...' : 'Enable MFA'}
                            </button>
                        </form>
                    </div>
                )}

                {step === 'recovery' && (
                    <div>
                        <div style={{ backgroundColor: 'var(--warn-soft)', border: '1px solid var(--status-warn)', borderRadius: '6px', padding: '16px', marginBottom: '16px' }}>
                            <strong>Save your recovery codes</strong>
                            <p style={{ fontSize: '13px', margin: '8px 0 12px', color: 'var(--status-warn)' }}>
                                These 10 single-use codes let you log in if you lose your authenticator app. Store them safely — you won't see them again.
                            </p>
                            <div style={{ fontFamily: 'monospace', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '12px' }}>
                                {recoveryCodes.map((c, i) => (
                                    <div key={i} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '4px', padding: '6px 10px', fontSize: '14px' }}>{c}</div>
                                ))}
                            </div>
                            <button onClick={() => { navigator.clipboard.writeText(recoveryCodes.join('\n')).then(() => { setCodesCopied(true); setTimeout(() => setCodesCopied(false), 2000); }); }}
                                style={{ padding: '8px 16px', backgroundColor: 'var(--accent)', color: 'var(--on-accent)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}>
                                {codesCopied ? 'Copied!' : 'Copy all codes'}
                            </button>
                        </div>
                        <button onClick={finish} disabled={refreshing}
                            style={{ width: '100%', padding: '10px', backgroundColor: 'var(--status-ok)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>
                            {refreshing ? 'Continuing...' : "Done — I've saved my codes, continue"}
                        </button>
                    </div>
                )}

                {onLogout && (
                    <div style={{ textAlign: 'center', marginTop: '20px' }}>
                        <button onClick={onLogout} style={{ background: 'none', border: 'none', color: 'var(--ink-muted)', fontSize: '13px', cursor: 'pointer', textDecoration: 'underline' }}>
                            Log out
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}

export default ForceMfaSetup;
