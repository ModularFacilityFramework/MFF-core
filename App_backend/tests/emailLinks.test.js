const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

describe('emailLinks', () => {
    const load = (frontendUrl) => {
        jest.resetModules();
        process.env.FRONTEND_URL = frontendUrl;
        return require('../src/core/utils/emailLinks');
    };

    test('joins onto a subpath deployment without doubling or dropping slashes', () => {
        const l = load('https://host.example/MFF-cloud/');
        expect(l.loginUrl()).toBe('https://host.example/MFF-cloud/login');
        expect(l.usersAdminUrl()).toBe('https://host.example/MFF-cloud/dashboard?tab=users');
        expect(l.supportUrl()).toBe('https://host.example/MFF-cloud/dashboard?tab=support');
    });

    test('works with no subpath', () => {
        const l = load('https://host.example');
        expect(l.loginUrl()).toBe('https://host.example/login');
    });

    test('reset link carries the token, encoded', () => {
        const l = load('https://host.example/app');
        expect(l.resetUrl('abc123')).toBe('https://host.example/app/reset?token=abc123');
        expect(l.buildFrontendUrl('/x', { q: 'a b&c' })).toBe('https://host.example/app/x?q=a+b%26c');
    });

    test('unset FRONTEND_URL gives no link at all, never a broken relative one', () => {
        const l = load('');
        expect(l.loginUrl()).toBe('');
        expect(l.resetUrl('t')).toBe('');
        expect(l.linkHtml('Go', l.loginUrl())).toBe('');
        expect(l.linkText('Go', l.loginUrl())).toBe('');
    });

    test('escapeHtml neutralises markup in user-supplied values', () => {
        const l = load('https://h');
        expect(l.escapeHtml('<script>"x"&\'y\'</script>')).toBe('&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;');
        expect(l.escapeHtml(null)).toBe('');
    });

    test('renderers: html has anchor + plain url, text has a bare url line', () => {
        const l = load('https://h/app');
        expect(l.linkHtml('Log in', 'https://h/app/login')).toContain('<a href="https://h/app/login">Log in</a>');
        expect(l.linkText('Login', 'https://h/app/login')).toBe('\nLogin: https://h/app/login\n');
    });
});
