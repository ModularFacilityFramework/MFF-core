import React, { useState } from 'react';
import api from './api/client';
import { useHoldReload } from './hooks/useHoldReload';

// ─── TOTP Setup Step (shown after successful registration) ────────────────────

function MfaSetupStep({ mfaSetupToken, onComplete }) {
    useHoldReload(true, 'two-step sign-in is being set up');
    const [step, setStep] = useState('intro'); // 'intro' | 'qr' | 'confirm' | 'recovery'
    const [qr, setQr] = useState('');
    const [secret, setSecret] = useState('');
    const [code, setCode] = useState('');
    const [recoveryCodes, setRecoveryCodes] = useState([]);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const [copied, setCopied] = useState(false);

    const handleStartSetup = async () => {
        setError('');
        setLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/register-init', { mfa_setup_token: mfaSetupToken });
            if (res.data?.success) {
                setQr(res.data.qr);
                setSecret(res.data.secret);
                setStep('qr');
            } else {
                setError(res.data?.message || 'Failed to initialise setup');
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to initialise setup');
        } finally {
            setLoading(false);
        }
    };

    const handleConfirm = async (e) => {
        e.preventDefault();
        setError('');
        if (!code.trim()) { setError('Please enter the code from your app'); return; }
        setLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/register-confirm', {
                mfa_setup_token: mfaSetupToken,
                code: code.trim()
            });
            if (res.data?.success) {
                setRecoveryCodes(res.data.recoveryCodes);
                setStep('recovery');
            } else {
                setError(res.data?.message || 'Invalid code');
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Invalid code');
        } finally {
            setLoading(false);
        }
    };

    const handleCopyCodes = () => {
        navigator.clipboard.writeText(recoveryCodes.join('\n')).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        });
    };

    if (step === 'intro') {
        return (
            <div style={{ maxWidth: '480px', margin: '0 auto', padding: '20px', textAlign: 'center' }}>
                <div style={{ fontSize: '48px', marginBottom: '16px' }}>🔐</div>
                <h3>Two-Factor Authentication Required</h3>
                <p style={{ color: 'var(--ink-muted)', marginBottom: '8px', lineHeight: '1.6' }}>
                    All accounts must use an authenticator app (Google Authenticator, Authy, etc.).
                    You will need it every time you log in.
                </p>
                <p style={{ color: 'var(--ink-muted)', fontSize: '13px', marginBottom: '24px' }}>
                    Install an authenticator app on your phone before continuing.
                </p>
                <button
                    onClick={handleStartSetup}
                    disabled={loading}
                    style={{ padding: '12px 28px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px' }}
                >
                    {loading ? 'Loading...' : 'Set up MFA'}
                </button>
                {error && <div style={{ color: 'var(--danger)', marginTop: '12px' }}>{error}</div>}
            </div>
        );
    }

    if (step === 'qr') {
        return (
            <div style={{ maxWidth: '480px', margin: '0 auto', padding: '20px' }}>
                <h3 style={{ textAlign: 'center' }}>Scan QR Code</h3>
                <p style={{ color: 'var(--ink-muted)', marginBottom: '16px', fontSize: '14px' }}>
                    Open your authenticator app and scan this QR code, then enter the 6-digit code below to confirm.
                </p>
                <div style={{ textAlign: 'center', marginBottom: '16px' }}>
                    <img src={qr} alt="TOTP QR Code" style={{ width: '200px', height: '200px', border: '4px solid var(--brand)', borderRadius: '8px' }} />
                </div>
                <details style={{ marginBottom: '16px', fontSize: '13px', color: 'var(--ink-muted)' }}>
                    <summary style={{ cursor: 'pointer' }}>Can't scan? Enter manually</summary>
                    <div style={{ marginTop: '8px', padding: '10px', backgroundColor: 'var(--surface-alt)', borderRadius: '4px', fontFamily: 'monospace', wordBreak: 'break-all' }}>
                        {secret}
                    </div>
                </details>
                {error && <div style={{ color: 'var(--danger)', marginBottom: '10px', fontSize: '14px' }}>{error}</div>}
                <form onSubmit={handleConfirm}>
                    <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        placeholder="Enter 6-digit code"
                        value={code}
                        onChange={e => setCode(e.target.value)}
                        maxLength={8}
                        style={{ width: '100%', padding: '10px', fontSize: '20px', textAlign: 'center', letterSpacing: '6px', marginBottom: '12px', boxSizing: 'border-box' }}
                        autoFocus
                        disabled={loading}
                    />
                    <button
                        type="submit"
                        disabled={loading}
                        style={{ width: '100%', padding: '12px', backgroundColor: 'var(--status-ok)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px' }}
                    >
                        {loading ? 'Verifying...' : 'Confirm and enable MFA'}
                    </button>
                </form>
            </div>
        );
    }

    if (step === 'recovery') {
        return (
            <div style={{ maxWidth: '480px', margin: '0 auto', padding: '20px' }}>
                <div style={{ textAlign: 'center', marginBottom: '16px' }}>
                    <div style={{ fontSize: '48px' }}>✅</div>
                    <h3>MFA Enabled!</h3>
                </div>
                <div style={{ backgroundColor: 'var(--warn-soft)', border: '1px solid var(--status-warn)', borderRadius: '6px', padding: '16px', marginBottom: '16px' }}>
                    <strong>Save your recovery codes</strong>
                    <p style={{ fontSize: '13px', margin: '8px 0 12px', color: 'var(--status-warn)' }}>
                        These 10 single-use codes allow you to log in if you lose access to your authenticator app.
                        Store them somewhere safe — you won't see them again.
                    </p>
                    <div style={{ fontFamily: 'monospace', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '12px' }}>
                        {recoveryCodes.map((c, i) => (
                            <div key={i} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '4px', padding: '6px 10px', fontSize: '14px' }}>
                                {c}
                            </div>
                        ))}
                    </div>
                    <button
                        onClick={handleCopyCodes}
                        style={{ padding: '8px 16px', backgroundColor: 'var(--accent)', color: 'var(--on-accent)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}
                    >
                        {copied ? 'Copied!' : 'Copy all codes'}
                    </button>
                </div>
                <button
                    onClick={onComplete}
                    style={{ width: '100%', padding: '12px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '15px' }}
                >
                    I've saved my codes — continue
                </button>
            </div>
        );
    }

    return null;
}

// ─── Registration Form ────────────────────────────────────────────────────────

function RegisterPage({ onCancel }) {
    // Form data state
    const [formData, setFormData] = useState({
        username: '',
        password: '',
        confirmPassword: '',
        first_name: '',
        last_name: '',
        email: '',
        university: '',
        company: '',
        faculty: '',
        institute: '',
        building: '',
        room: '',
        phone_number: '',
        profile_link: '',
        photo_link: '',
        linkedin_link: '',
        group_website: ''
    });

    // State for form submission
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState('');
    const [step, setStep] = useState('form'); // 'form' | 'mfa' | 'done'
    const [mfaSetupToken, setMfaSetupToken] = useState('');
    // nobody is signed in, so nothing typed here is kept: a reload after an update must not empty the form
    useHoldReload(step === 'form' && Object.values(formData).some(Boolean), 'this registration form is not sent yet');


    // Handle input changes
    const handleChange = (e) => {
        const { name, value } = e.target;
        setFormData({
            ...formData,
            [name]: value
        });
    };

    // Handle form submission
    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        setIsLoading(true);

        // Validate passwords match
        if (formData.password !== formData.confirmPassword) {
            setError('Passwords do not match');
            setIsLoading(false);
            return;
        }

        // Validate required fields
        const requiredFields = ['username', 'password', 'first_name', 'last_name', 'email'];
        for (const field of requiredFields) {
            if (!formData[field]) {
                setError(`${field.replace('_', ' ')} is required`);
                setIsLoading(false);
                return;
            }
        }

        try {
            // Submit registration
            const { confirmPassword, ...payload } = formData;
            const response = await api.post('/auth/register-mail', payload);

            if (response.data.success) {
                setMfaSetupToken(response.data.mfaSetupToken || '');
                setStep('mfa');
                window.scrollTo(0, 0); // Scroll to top to show success message
            } else {
                setError(response.data.message || 'Registration failed');
            }
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to register. Please try again.');
        } finally {
            setIsLoading(false);
        }
    };

    if (step === 'mfa') {
        return (
            <div style={{ maxWidth: '600px', margin: '0 auto', padding: '20px' }}>
                <div style={{ color: 'var(--status-ok)', textAlign: 'center', marginBottom: '20px', fontSize: '14px' }}>
                    Registration submitted! Your account is pending administrator approval.
                </div>
                <MfaSetupStep
                    mfaSetupToken={mfaSetupToken}
                    onComplete={() => setStep('done')}
                />
            </div>
        );
    }

    if (step === 'done') {
        return (
            <div style={{ maxWidth: '600px', margin: '0 auto', padding: '20px', textAlign: 'center' }}>
                <div style={{ fontSize: '48px', marginBottom: '16px' }}>📧</div>
                <h3>Registration submitted</h3>
                <p style={{ color: 'var(--ink-muted)' }}>
                    Your account is pending administrator approval. You will receive an email when your account has been activated.
                </p>
                <button
                    onClick={onCancel}
                    style={{ marginTop: '20px', padding: '10px 24px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                    Return to Login
                </button>
            </div>
        );
    }

    return (
        <div style={{ maxWidth: '600px', margin: '0 auto', padding: '20px' }}>
            <form onSubmit={handleSubmit}>
                    {error && <div style={{ color: 'var(--danger)', marginBottom: '20px' }}>{error}</div>}
                    
                    <h3>Required Information</h3>
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Username *</label>
                        <input
                            type="text"
                            name="username"
                            value={formData.username}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                            required
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>First Name *</label>
                        <input
                            type="text"
                            name="first_name"
                            value={formData.first_name}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                            required
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Last Name *</label>
                        <input
                            type="text"
                            name="last_name"
                            value={formData.last_name}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                            required
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Email *</label>
                        <input
                            type="email"
                            name="email"
                            value={formData.email}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                            required
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Password *</label>
                        <input
                            type="password"
                            name="password"
                            value={formData.password}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                            required
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Confirm Password *</label>
                        <input
                            type="password"
                            name="confirmPassword"
                            value={formData.confirmPassword}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                            required
                        />
                    </div>
                    
                    
                    <h3>Optional Information</h3>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>University</label>
                        <input
                            type="text"
                            name="university"
                            value={formData.university}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Company</label>
                        <input
                            type="text"
                            name="company"
                            value={formData.company}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Faculty</label>
                        <input
                            type="text"
                            name="faculty"
                            value={formData.faculty}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Institute</label>
                        <input
                            type="text"
                            name="institute"
                            value={formData.institute}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Building</label>
                        <input
                            type="text"
                            name="building"
                            value={formData.building}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Room</label>
                        <input
                            type="text"
                            name="room"
                            value={formData.room}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Phone Number</label>
                        <input
                            type="text"
                            name="phone_number"
                            value={formData.phone_number}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Profile Link</label>
                        <input
                            type="url"
                            name="profile_link"
                            value={formData.profile_link}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>LinkedIn Link</label>
                        <input
                            type="url"
                            name="linkedin_link"
                            value={formData.linkedin_link}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div className="form-group" style={{ marginBottom: '15px' }}>
                        <label>Group Website</label>
                        <input
                            type="url"
                            name="group_website"
                            value={formData.group_website}
                            onChange={handleChange}
                            style={{ width: '100%', padding: '8px' }}
                        />
                    </div>
                    
                    <div style={{ marginTop: '20px' }}>
                        <button 
                            type="submit" 
                            disabled={isLoading}
                            style={{ 
                                padding: '10px 20px', 
                                backgroundColor: 'var(--brand)', 
                                color: 'var(--on-chrome)', 
                                border: 'none', 
                                borderRadius: '4px',
                                cursor: 'pointer',
                                marginRight: '10px'
                            }}
                        >
                            {isLoading ? 'Submitting...' : 'Register'}
                        </button>
                        <button 
                            type="button" 
                            onClick={onCancel}
                            style={{ 
                                padding: '10px 20px', 
                                backgroundColor: 'var(--surface-alt)', 
                                border: '1px solid var(--line)', 
                                borderRadius: '4px',
                                cursor: 'pointer'
                            }}
                        >
                            Cancel
                        </button>
                    </div>
                </form>
        </div>
    );
}

export default RegisterPage;
