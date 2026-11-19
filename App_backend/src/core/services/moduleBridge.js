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
const { getLogger } = require('./logger');
const { HEADER, createDelegation } = require('./moduleDelegation');

const log = getLogger('moduleBridge');
const DEFAULT_TIMEOUT_MS = 15000;

// Never throws - module-not-installed, network errors, timeouts, and
// non-2xx responses all become { ok: false, ... } instead of an exception,
// so a caller can always safely inspect the result with no try/catch of
// its own. token is the CALLING user's own bearer token (the caller reads
// it off its own req.headers.authorization and passes it through
// explicitly) - never a service/admin identity, so the target module's own
// authenticateToken/checkRole and any per-user ownership checks apply
// exactly as if that user had called it directly.
//
// Every non-ok outcome is also logged server-side (journalctl -u
// mff-core-backend.service), not just returned to the caller - a module's
// own settings/debug endpoint may not always surface { status, error } back
// to whoever's looking, and asking someone to extract a live browser token
// just to see a failure reason is a worse debugging path than reading the
// backend's own log of exactly what it tried and what came back.
// `caller` (set by core itself, never by a module: moduleLoader.js binds it to the calling module's own id) is
// the module making the call. When that module declares `moduleId` in its manifest "requires", the request
// carries a signed delegation (see moduleDelegation.js) so the target's module gate lets it through on behalf of
// a user who may use the caller, even if that user has no grant on the target.
async function callModule(token, moduleId, method, path, { params, body, timeoutMs = DEFAULT_TIMEOUT_MS, caller } = {}) {
    const target = getModules().find((m) => m.id === moduleId);
    if (!target || !target.mountPath) {
        const error = `Module '${moduleId}' is not installed/active`;
        log.warn({ moduleId, method, path }, `callModule failed: ${error}`);
        return { ok: false, status: 0, data: null, error };
    }
    if (!token) {
        log.warn({ moduleId, method, path }, 'callModule failed: no token provided to forward');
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

    const headers = { Authorization: token.startsWith('Bearer ') ? token : `Bearer ${token}` };
    if (caller) {
        const callerEntry = getModules().find((m) => m.id === caller);
        if (callerEntry && (callerEntry.requires || []).includes(moduleId)) {
            headers[HEADER] = createDelegation({ caller, target: moduleId, authorization: headers.Authorization });
        } else {
            log.warn({ caller, moduleId, path }, `module '${caller}' calls '${moduleId}' but does not list it in manifest "requires" - the call is made as the user only (a user without access to '${moduleId}' is refused)`);
        }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            method,
            headers: { ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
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

        const error = res.ok ? null : ((data && (data.message || data.error)) || `HTTP ${res.status}`);
        if (!res.ok) {
            log.warn({ moduleId, method, path: url.pathname, status: res.status }, `callModule non-2xx: ${error}`);
        }
        return { ok: res.ok, status: res.status, data, error };
    } catch (err) {
        const error = err.name === 'AbortError' ? 'Request timed out' : err.message;
        log.error({ moduleId, method, path: url.pathname, err }, `callModule request failed: ${error}`);
        return {
            ok: false,
            status: 0,
            data: null,
            error
        };
    } finally {
        clearTimeout(timeoutId);
    }
}

module.exports = { callModule };
