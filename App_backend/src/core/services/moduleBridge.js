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
const { CALLER_HEADER } = require('../middleware/bodyErrors');
const DEFAULT_TIMEOUT_MS = 15000;
// The 5th argument takes only these (`caller` is core's own). Data put anywhere else is not sent.
const OPTIONS = ['params', 'body', 'timeoutMs', 'caller'];
const METHODS_WITH_BODY = ['POST', 'PUT', 'PATCH'];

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
async function callModule(token, moduleId, method, path, options = {}) {
    const given = options || {};
    const { params, body, timeoutMs = DEFAULT_TIMEOUT_MS, caller } = given;
    // The data passed AS the options, or as { data }, used to be dropped without a word: the other module then got a
    // request with no body and failed with its own, unrelated-looking error. Only key names are reported, never values.
    const unknown = Object.keys(given).filter((key) => !OPTIONS.includes(key));
    if (unknown.length) {
        const names = unknown.slice(0, 10).join(', ') + (unknown.length > 10 ? ', ...' : '');
        if (body === undefined && METHODS_WITH_BODY.includes(String(method).toUpperCase())) {
            const error = `callModule sent nothing: its 5th argument takes only { params, body, timeoutMs }, and it got ${names}. Put the data inside body: { body: { ... } }`;
            log.warn({ caller, moduleId, method, path }, `callModule failed: ${error}`);
            return { ok: false, status: 0, data: null, error };
        }
        log.warn({ caller, moduleId, method, path }, `callModule ignored unknown option(s): ${names}`);
    }
    const callerEntry = caller ? getModules().find((m) => m.id === caller) : null;
    const optional = !!callerEntry && (callerEntry.optionalCalls || []).some((o) => o.module === moduleId);
    const target = getModules().find((m) => m.id === moduleId);
    if (!target || !target.mountPath) {
        const error = `Module '${moduleId}' is not installed/active`;
        // expected for an "optionalCalls" target: not worth a warning
        if (!optional) log.warn({ moduleId, method, path }, `callModule failed: ${error}`);
        return { ok: false, status: 0, data: null, error, notInstalled: true };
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
        headers[CALLER_HEADER] = String(caller);   // for the log only: it opens nothing
        if (optional || (callerEntry && (callerEntry.requires || []).includes(moduleId))) {
            headers[HEADER] = createDelegation({ caller, target: moduleId, authorization: headers.Authorization });
        } else {
            log.warn({ caller, moduleId, path }, `module '${caller}' calls '${moduleId}' but lists it in neither manifest "requires" nor "optionalCalls" - the call is made as the user only (a user without access to '${moduleId}' is refused)`);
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
            log.warn({ caller, moduleId, method, path: url.pathname, status: res.status }, `callModule non-2xx: ${error}`);
        }
        return { ok: res.ok, status: res.status, data, error };
    } catch (err) {
        const error = err.name === 'AbortError' ? 'Request timed out' : err.message;
        log.error({ caller, moduleId, method, path: url.pathname, err }, `callModule request failed: ${error}`);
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
