// Did this app's own pages make this request? Needed wherever a COOKIE can sign a request in (a module's own sign-in:
// moduleIdentify.js, and moduleUpgrade.js with { identify }). A browser attaches a cookie whoever caused the request:
// another web site, or another host of the same site (a neighbour under the same university domain), which a SameSite
// cookie does not stop. Core's access token does not need this: no browser adds it by itself.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originOf(url) {
    try {
        const origin = new URL(String(url).trim()).origin;
        return origin === 'null' ? null : origin.toLowerCase();
    } catch (_) {
        return null;
    }
}

// The origins the admin has named as this app: FRONTEND_URL (its path is ignored) and CORS_ORIGINS.
function trustedOrigins({ frontendUrl = '', corsOrigins = '' } = {}) {
    return new Set([frontendUrl, ...String(corsOrigins || '').split(',')].map(originOf).filter(Boolean));
}

// A named origin, or the very host the request was sent to. X-Forwarded-Host is deliberately not read: a page can set it.
function isOwnOrigin(originHeader, hostHeader, trusted) {
    const origin = originOf(originHeader);
    if (!origin) return false;                                   // includes the literal "null" (sandboxed or hidden origin)
    if (trusted.has(origin)) return true;
    return !!hostHeader && new URL(origin).host === String(hostHeader).toLowerCase();
}

/**
 * Why the request must be refused, or null when it may go on. `safe` = the request only reads (GET, HEAD, OPTIONS).
 * - Sec-Fetch-Site (set by the browser, a page cannot forge it; sent over HTTPS and on localhost) must say
 *   same-origin, or name one of the app's own origins; "none" (typed address, bookmark) only for a read.
 * - Without it (plain HTTP, old browsers, WebSocket handshakes even over HTTPS): an Origin header must be the app's
 *   own; a request that changes something must have one. A read with no Origin (a page load, an image) is let
 *   through, so reads must never change anything.
 * Behind Apache without ProxyPreserveHost (the documented config) the Host header is the backend's own address, so the
 * public origin is then recognised only because FRONTEND_URL or CORS_ORIGINS names it.
 */
function crossSiteRefusal(req, trusted, { safe = SAFE_METHODS.has(req.method) } = {}) {
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    const own = origin !== undefined && isOwnOrigin(origin, req.headers.host, trusted);
    if (site !== undefined) {
        if (site === 'same-origin' || own || (site === 'none' && safe)) return null;
        return `Sec-Fetch-Site is "${String(site).slice(0, 20)}"`;
    }
    if (origin !== undefined) return own ? null : 'the Origin header is not this app';
    return safe ? null : 'no Origin header on a request that can change something';
}

module.exports = { trustedOrigins, isOwnOrigin, crossSiteRefusal };
