const config = require('../config/app');

// Absolute links for emails. config.frontendUrl (FRONTEND_URL in .env) already
// includes the deployment subpath, e.g. https://host/MFF-cloud - never add a
// basename here. Every helper returns '' when FRONTEND_URL is unset, and the
// renderers turn '' into '' so the email goes out without a link block rather
// than with a broken relative one.

function buildFrontendUrl(path = '', query = {}) {
    const base = (config.frontendUrl || '').trim().replace(/\/+$/, '');
    if (!base) return '';
    const cleanPath = path ? (path.startsWith('/') ? path : `/${path}`) : '';
    const qs = new URLSearchParams(
        Object.entries(query).filter(([, v]) => v !== undefined && v !== null)
    ).toString();
    return `${base}${cleanPath}${qs ? `?${qs}` : ''}`;
}

const loginUrl = () => buildFrontendUrl('/login');
const usersAdminUrl = () => buildFrontendUrl('/dashboard', { tab: 'users' });
const supportUrl = () => buildFrontendUrl('/dashboard', { tab: 'support' });
const resetUrl = (token) => buildFrontendUrl('/reset', { token });

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// For sendEmail (HTML): a button-style link plus the plain URL underneath for
// clients that strip links.
function linkHtml(label, url) {
    if (!url) return '';
    const safe = escapeHtml(url);
    return `<p><a href="${safe}">${escapeHtml(label)}</a></p><p style="font-size:12px;color:#666">${safe}</p>`;
}

// For sendLocalMail (plain text only): a bare URL line.
function linkText(label, url) {
    if (!url) return '';
    return `\n${label}: ${url}\n`;
}

module.exports = {
    buildFrontendUrl,
    loginUrl,
    usersAdminUrl,
    supportUrl,
    resetUrl,
    escapeHtml,
    linkHtml,
    linkText
};
