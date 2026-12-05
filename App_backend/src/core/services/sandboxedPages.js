// A module may send a page it does not trust (a job's report) with CSP "sandbox" without allow-same-origin: the page
// then has no origin at all. Two of the headers helmet puts on every answer then break the page itself:
//  - X-Frame-Options: SAMEORIGIN refuses every frame INSIDE it (a report's plots): one of that frame's ancestors has no
//    origin that could be "the same". The browser shows "refused to connect" (ERR_BLOCKED_BY_RESPONSE);
//  - Cross-Origin-Opener-Policy refuses every new tab the page opens.
// Neither header, nor CSP frame-ancestors, can say "only inside MFF" once an ancestor has no origin. So both are left
// off, only where the page is sandboxed that way AND is a module route whose URL carries its own secret
// ("publicRoutes", "queryTokenRoutes"): another site cannot frame it without already holding that secret. Every other
// answer keeps both.
const { beforeHeadersSent } = require('../utils/beforeHeadersSent');

const BLOCKING = ['X-Frame-Options', 'Cross-Origin-Opener-Policy'];

// Does this Content-Security-Policy (one value or several, each one or several policies) leave the page with no origin?
function hasNoOrigin(csp) {
    return [].concat(csp || []).some((value) => String(value).split(',').some((policy) => {
        const sandbox = policy.split(';').map((d) => d.trim().toLowerCase().split(/\s+/)).find((d) => d[0] === 'sandbox');
        return Boolean(sandbox) && !sandbox.includes('allow-same-origin');
    }));
}

// hasSecretUrl(req): is this a read of a module route whose URL carries its own credential?
function sandboxedPageHeaders({ hasSecretUrl }) {
    return (req, res, next) => {
        if (hasSecretUrl(req)) {
            beforeHeadersSent(res, () => {
                if (hasNoOrigin(res.getHeader('content-security-policy'))) BLOCKING.forEach((name) => res.removeHeader(name));
            });
        }
        next();
    };
}

module.exports = { sandboxedPageHeaders, hasNoOrigin };
