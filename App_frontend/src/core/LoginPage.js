import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import api, { buildPublicAssetUrl } from './api/client';
import { getConfig } from './config/appConfig';
import { useHoldReload } from './hooks/useHoldReload';

// ─── MFA Challenge Screen ─────────────────────────────────────────────────────

function MfaChallenge({ mfaSessionToken, onSuccess }) {
    useHoldReload(true, 'you are signing in');
    const [method, setMethod] = useState('totp'); // 'totp' | 'recovery' | 'email'
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [emailSent, setEmailSent] = useState(false);

    const handleSendEmail = async () => {
        setError('');
        setLoading(true);
        try {
            await api.post('/auth/mfa/request-email', { mfa_session_token: mfaSessionToken });
            setEmailSent(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to send email');
        } finally {
            setLoading(false);
        }
    };

    const handleVerify = async (e) => {
        e.preventDefault();
        setError('');
        if (!code.trim()) { setError('Please enter your code'); return; }
        setLoading(true);
        try {
            const endpoints = {
                totp: '/auth/mfa/verify-totp',
                recovery: '/auth/mfa/verify-recovery',
                email: '/auth/mfa/verify-email',
            };
            const body = { mfa_session_token: mfaSessionToken, code: code.trim() };
            const res = await api.post(endpoints[method], body);
            if (res.data?.success) {
                onSuccess(res.data.accessToken, res.data.refreshToken, res.data.user);
            } else {
                setError(res.data?.message || 'Verification failed');
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Verification failed');
        } finally {
            setLoading(false);
        }
    };

    const switchMethod = (m) => { setMethod(m); setCode(''); setError(''); setEmailSent(false); };

    const tabStyle = (active) => ({
        padding: '8px 16px',
        cursor: 'pointer',
        fontWeight: active ? 'bold' : 'normal',
        color: active ? 'var(--brand)' : 'var(--ink-muted)',
        background: 'none',
        border: 'none',
        borderBottom: active ? '2px solid var(--brand)' : '2px solid transparent',
        fontSize: '14px',
    });

    return (
        <div style={{ maxWidth: '380px', margin: '0 auto', padding: '20px', textAlign: 'left' }}>
            <h3 style={{ textAlign: 'center', marginBottom: '6px' }}>Two-Factor Authentication</h3>
            <p style={{ textAlign: 'center', color: 'var(--ink-muted)', fontSize: '14px', marginBottom: '20px' }}>
                Choose a verification method
            </p>

            {/* Method tabs */}
            <div style={{ display: 'flex', borderBottom: '1px solid var(--line)', marginBottom: '20px', justifyContent: 'center' }}>
                <button type="button" style={tabStyle(method === 'totp')} onClick={() => switchMethod('totp')}>Authenticator</button>
                <button type="button" style={tabStyle(method === 'email')} onClick={() => switchMethod('email')}>Email code</button>
                <button type="button" style={tabStyle(method === 'recovery')} onClick={() => switchMethod('recovery')}>Recovery</button>
            </div>

            {error && <div style={{ color: 'var(--danger)', marginBottom: '12px', fontSize: '14px' }}>{error}</div>}

            {method === 'totp' && (
                <form onSubmit={handleVerify}>
                    <p style={{ fontSize: '14px', color: 'var(--ink-muted)', marginBottom: '12px' }}>
                        Enter the 6-digit code from your authenticator app.
                    </p>
                    <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        placeholder="000000"
                        value={code}
                        onChange={e => setCode(e.target.value)}
                        maxLength={8}
                        style={{ width: '100%', padding: '10px', fontSize: '20px', textAlign: 'center', letterSpacing: '6px', marginBottom: '12px', boxSizing: 'border-box' }}
                        autoFocus
                        disabled={loading}
                    />
                    <button type="submit" disabled={loading} style={{ width: '100%', padding: '10px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px' }}>
                        {loading ? 'Verifying...' : 'Verify'}
                    </button>
                </form>
            )}

            {method === 'email' && (
                <form onSubmit={handleVerify}>
                    <p style={{ fontSize: '14px', color: 'var(--ink-muted)', marginBottom: '12px' }}>
                        {emailSent ? 'A 6-digit code was sent to your registered email address.' : 'We will send a 6-digit code to your registered email address.'}
                    </p>
                    {!emailSent && (
                        <button type="button" onClick={handleSendEmail} disabled={loading}
                            style={{ width: '100%', padding: '10px', backgroundColor: 'var(--status-ok)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px', marginBottom: '12px' }}>
                            {loading ? 'Sending...' : 'Send code to my email'}
                        </button>
                    )}
                    {emailSent && (
                        <>
                            <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                placeholder="000000"
                                value={code}
                                onChange={e => setCode(e.target.value)}
                                maxLength={6}
                                style={{ width: '100%', padding: '10px', fontSize: '20px', textAlign: 'center', letterSpacing: '6px', marginBottom: '12px', boxSizing: 'border-box' }}
                                autoFocus
                                disabled={loading}
                            />
                            <button type="submit" disabled={loading} style={{ width: '100%', padding: '10px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px', marginBottom: '8px' }}>
                                {loading ? 'Verifying...' : 'Verify'}
                            </button>
                            <button type="button" onClick={() => { setEmailSent(false); setCode(''); }} style={{ width: '100%', padding: '8px', background: 'none', border: 'none', color: 'var(--brand)', cursor: 'pointer', fontSize: '13px' }}>
                                Resend code
                            </button>
                        </>
                    )}
                </form>
            )}

            {method === 'recovery' && (
                <form onSubmit={handleVerify}>
                    <p style={{ fontSize: '14px', color: 'var(--ink-muted)', marginBottom: '12px' }}>
                        Enter one of your 10-character recovery codes (e.g. <code>ABCD-EFGH-IJKL</code>). Each code can only be used once.
                    </p>
                    <input
                        type="text"
                        placeholder="XXXX-XXXX-XXXX"
                        value={code}
                        onChange={e => setCode(e.target.value.toUpperCase())}
                        maxLength={14}
                        style={{ width: '100%', padding: '10px', fontSize: '16px', textAlign: 'center', letterSpacing: '2px', marginBottom: '12px', boxSizing: 'border-box' }}
                        autoFocus
                        disabled={loading}
                    />
                    <button type="submit" disabled={loading} style={{ width: '100%', padding: '10px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px' }}>
                        {loading ? 'Verifying...' : 'Verify'}
                    </button>
                </form>
            )}
        </div>
    );
}

// ─── Main Login Page ──────────────────────────────────────────────────────────

function LoginPage() {
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [resetMessage, setResetMessage] = useState('');
    const [resetLoading, setResetLoading] = useState(false);
    const [loginLogo, setLoginLogo] = useState('');
    const [appTitle, setAppTitle] = useState('');
    const [mfaRequired, setMfaRequired] = useState(false);
    const [mfaSessionToken, setMfaSessionToken] = useState('');
    // Default 'standard' reproduces today's exact behavior (Register button shown)
    // until the fetch resolves - see docs/MFF-Core_predetermined-mode.md.
    const [deploymentMode, setDeploymentMode] = useState('standard');

    const navigate = useNavigate();
    const location = useLocation();

    // ProtectedRoute sends a logged-out visitor here with the page they asked for in
    // location.state.from (an email link such as /dashboard?tab=users lands this way).
    // Return them there after login; anything else goes to the dashboard.
    const from = location.state?.from;
    const afterLoginPath =
        from?.pathname && from.pathname !== '/login' && from.pathname.startsWith('/')
            ? `${from.pathname}${from.search || ''}${from.hash || ''}`
            : '/dashboard';
    const auth = useAuth();

    // Shared by the manual form submit (handleLogin) and the predetermined-mode
    // auto-login effect below, so both go through the exact same login call.
    const submitLogin = async (loginUsername, loginPassword) => {
        setError('');
        setIsLoading(true);
        try {
            const response = await auth.login(loginUsername, loginPassword);
            if (response?.mfa_required) {
                setMfaRequired(true);
                setMfaSessionToken(response.mfa_session_token);
            } else if (response?.success) {
                navigate(afterLoginPath, { replace: true });
            } else {
                setError(response?.message || 'Login failed');
            }
        } catch (err) {
            const msg = err.response?.data?.message || err.message || 'Failed to connect to server';
            setError(msg);
        } finally {
            setIsLoading(false);
        }
    };

    // Fetch app config and login logo
    useEffect(() => {
        const loadLoginData = async () => {
            try {
                // Get app title from config
                const config = await getConfig();
                setAppTitle(config.bannerTitle || config.appName || 'Application');
                setDeploymentMode(config.deploymentMode || 'standard');

                // Fetch login logo
                const logoResponse = await api.get('/login-logo');
                if (logoResponse.data?.loginLogoUrl) {
                    setLoginLogo(buildPublicAssetUrl(logoResponse.data.loginLogoUrl));
                }

                // Predetermined-mode tester QR codes/links embed ?username=&password= so
                // scanning one logs the tester straight in with no form to fill in. Only
                // honored once the backend has actually confirmed deploymentMode is
                // 'predetermined' - a standard deployment's login page never acts on
                // credentials passed in a URL. See docs/MFF-Core_predetermined-mode.md.
                if (config.deploymentMode === 'predetermined') {
                    const params = new URLSearchParams(location.search);
                    const autoUsername = params.get('username');
                    const autoPassword = params.get('password');
                    if (autoUsername && autoPassword) {
                        setUsername(autoUsername);
                        setPassword(autoPassword);
                        submitLogin(autoUsername, autoPassword);
                    }
                }
            } catch (err) {
                console.error('Error loading login data:', err);
            }
        };

        loadLoginData();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleLogin = async (e) => {
        e.preventDefault();
        if (!username || !password) {
            setError('Username and password are required');
            return;
        }
        await submitLogin(username, password);
   };

    const handleMfaSuccess = async (accessToken, refreshToken, user) => {
        await auth.finalizeLogin(accessToken, refreshToken, user);
        navigate(afterLoginPath, { replace: true });
    };

const handleResetPassword = async () => {
    // Clear previous messages
    setResetMessage('');
    setError('');

    // console debug removed

    // Validate username
    if (!username.trim()) {
        // console debug removed
        setError('Please enter your username first');
        return;
    }

    setResetLoading(true);

    try {
        await api.post('/auth/reset-password-request', {
            username: username.trim(),
        });

        setResetMessage('If your account exists, a password reset link has been sent to your email.');
    } catch (err) {
        console.error('Reset request error:', err);
        // Always display the same message even if the request fails
        // This prevents username enumeration attacks
        setResetMessage('If your account exists, a password reset link has been sent to your email.');
    } finally {
        setResetLoading(false);
    }
};

    return (
        <div style={{ marginTop: '50px', textAlign: 'center', padding: '20px' }}>
            {/* App Title */}
            {appTitle && (
                <h1 style={{
                    fontSize: '32px',
                    fontWeight: 'bold',
                    color: 'var(--ink)',
                    marginBottom: '30px',
                    letterSpacing: '0.5px'
                }}>
                    {appTitle}
                </h1>
            )}

            {/* Login Logo */}
            <div style={{ marginBottom: '30px', display: 'flex', justifyContent: 'center' }}>
                {loginLogo ? (
                    <img
                        src={loginLogo}
                        alt={`${appTitle} Logo`}
                        style={{
                            maxWidth: '400px',
                            maxHeight: '200px',
                            objectFit: 'contain',
                            borderRadius: '8px'
                        }}
                    />
                ) : (
                    <div style={{
                        width: '400px',
                        height: '200px',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        border: '2px dashed var(--line)',
                        borderRadius: '8px',
                        backgroundColor: 'var(--surface-alt)',
                        color: 'var(--ink-muted)'
                    }}>
                        <div style={{ fontSize: '64px', marginBottom: '15px' }}>🖼️</div>
                        <div style={{ fontSize: '14px', fontWeight: 'bold' }}>Login Logo</div>
                        <div style={{ fontSize: '12px', marginTop: '5px' }}>Configure in Setup → Preferences → Appearance</div>
                    </div>
                )}
            </div>

            {mfaRequired ? (
                <MfaChallenge mfaSessionToken={mfaSessionToken} onSuccess={handleMfaSuccess} />
            ) : (
            <>
            <h2 style={{ marginBottom: '20px' }}>Login</h2>
            {error && <div role="alert" id="loginError" style={{ color: 'var(--danger)', marginBottom: '10px' }}>{error}</div>}
            {resetMessage && <div role="status" aria-live="polite" id="resetMsg" style={{ color: 'var(--status-ok)', marginBottom: '10px' }}>{resetMessage}</div>}
            <form onSubmit={handleLogin} aria-describedby={error ? 'loginError' : undefined}>
                <div style={{ marginBottom: '10px' }}>
                    <label htmlFor="usernameInput" style={{ display: 'block', marginBottom: '4px' }}>Username</label>
                    <input
                        id="usernameInput"
                        name="username"
                        type="text"
                        placeholder="Enter your username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        disabled={isLoading || resetLoading}
                        autoComplete="username"
                        aria-invalid={!!error}
                    />
                </div>
                <div style={{ position: 'relative', display: 'inline-block' }}>
                    <label htmlFor="passwordInput" style={{ display: 'block', marginBottom: '4px' }}>Password</label>
                    <input
                        id="passwordInput"
                        name="password"
                        type={showPassword ? "text" : "password"}
                        placeholder="Enter your password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        style={{ marginTop: '4px', paddingRight: '30px' }}
                        disabled={isLoading || resetLoading}
                        autoComplete="current-password"
                        aria-invalid={!!error}
                    />
                    <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                        style={{
                            position: 'absolute',
                            right: '5px',
                            top: '60%',
                            transform: 'translateY(-50%)',
                            border: 'none',
                            background: 'transparent',
                            cursor: 'pointer',
                            padding: '0 5px',
                            marginTop: '0'
                        }}
                        disabled={isLoading || resetLoading}
                    >
                        {showPassword ? '👁️' : '👁️‍🗨️'}
                    </button>
                </div>
                <div>
                    <button
                        type="submit"
                        style={{ marginTop: '20px' }}
                        disabled={isLoading || resetLoading}
                        aria-busy={isLoading}
                    >
                        {isLoading ? 'Logging in...' : 'Login'}
                    </button>
                </div>
                <div style={{ marginTop: '10px' }}>
                    <button
                        type="button"
                        onClick={handleResetPassword}
                        style={{
                            color: 'var(--brand)',
                            background: 'transparent',
                            border: 'none',
                            textDecoration: 'underline',
                            fontSize: '14px',
                            marginRight: '15px',
                            cursor: 'pointer'
                        }}
                        disabled={resetLoading}
                        aria-busy={resetLoading}
                        aria-describedby="resetMsg"
                    >
                        {resetLoading ? 'Processing...' : 'Forgot password?'}
                    </button>
                    {deploymentMode !== 'predetermined' && (
                        <button
                            type="button"
                            onClick={() => navigate('/register')}
                            style={{
                                color: 'var(--brand)',
                                background: 'transparent',
                                border: 'none',
                                textDecoration: 'underline',
                                fontSize: '14px',
                                cursor: 'pointer'
                            }}
                        >
                            Register
                        </button>
                    )}
                </div>
            </form>
            </>
            )}
        </div>
    );
}

export default LoginPage;
