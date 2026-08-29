// Generic module-to-module HTTP bridge - "Modules never import directly
// from each other. All cross-module communication goes through core" (see
// CLAUDE.md's MFF architecture rules). Core resolves any installed
// module's own mountPath from its own registry and calls it over a real
// loopback HTTP request, the same way any other client would - it never
// hardcodes which specific modules exist or what their APIs look like. A
// module wanting a named, convenient wrapper around another module's API
// (e.g. a slurm.getResourceProfile() helper) builds that wrapper itself,
// in its own repo, on top of this primitive - core only ever provides the
// generic "reach another installed module" mechanism.
const { getModules } = require('./moduleRegistry');
const config = require('../config/app');

const DEFAULT_TIMEOUT_MS = 15000;

// Never throws - module-not-installed, network errors, timeouts, and
// non-2xx responses all become { ok: false, ... } instead of an exception,
// so a caller can always safely inspect the result with no try/catch of
// its own. token is the CALLING user's own bearer token (the caller reads
// it off its own req.headers.authorization and passes it through
// explicitly) - never a service/admin identity, so the target module's own
// authenticateToken/checkRole and any per-user ownership checks apply
// exactly as if that user had called it directly.
async function callModule(token, moduleId, method, path, { params, body, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const target = getModules().find((m) => m.id === moduleId);
    if (!target || !target.mountPath) {
        return { ok: false, status: 0, data: null, error: `Module '${moduleId}' is not installed/active` };
    }
    if (!token) {
        return { ok: false, status: 0, data: null, error: 'No token provided to forward' };
    }

    // Built entirely from core's own trusted config/registry - moduleId is
    // meant to be a literal string a module's own developer writes in their
    // source, never user input, and the host/port here can never be
    // influenced by a caller, so this can't be turned into a request to an
    // arbitrary host.
    const url = new URL(`http://127.0.0.1:${config.port}${config.apiBasePath}${target.mountPath}${path}`);
    if (params) {
        for (const [key, value] of Object.entries(params)) {
            if (value !== undefined && value !== null) url.searchParams.set(key, value);
        }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            method,
            headers: {
                Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}`,
                ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: controller.signal
        });

        // Always read as raw bytes first, then decide how to interpret them
        // - a target route can be a raw file download (e.g. SLURM's job
        // file endpoints), and forcing res.text() on binary content would
        // silently corrupt it. JSON/text bodies get parsed for convenience;
        // anything else comes back as a plain Buffer, untouched.
        const contentType = res.headers.get('content-type') || '';
        const raw = Buffer.from(await res.arrayBuffer());
        let data;
        if (contentType.includes('application/json')) {
            try { data = JSON.parse(raw.toString('utf8')); } catch (_) { data = null; }
        } else if (contentType.startsWith('text/')) {
            data = raw.toString('utf8');
        } else {
            data = raw;
        }

        return {
            ok: res.ok,
            status: res.status,
            data,
            error: res.ok ? null : ((data && (data.message || data.error)) || `HTTP ${res.status}`)
        };
    } catch (err) {
        return {
            ok: false,
            status: 0,
            data: null,
            error: err.name === 'AbortError' ? 'Request timed out' : err.message
        };
    } finally {
        clearTimeout(timeoutId);
    }
}

module.exports = { callModule };
