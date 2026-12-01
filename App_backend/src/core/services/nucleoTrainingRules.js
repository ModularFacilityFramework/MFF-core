// What a module may ask of Nucleo's AI training-data store (Nucleo 0.16.0, /api/v1/training), used by
// nucleoService.js (coreApi.nucleo.training). Reading and reviewing only: MFF writes no records of its own. Anything
// not listed here is refused by core, whatever Nucleo's clients file would allow. The values are Nucleo's to check.

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const LIST_QUERY = ['case', 'key', 'status', 'app', 'instrument', 'marked_by', 'complete', 'linked_to', 'rel', 'since', 'until', 'after', 'limit', 'full'];
const SUBJECT_QUERY = /^subject\.[A-Za-z0-9_.-]{1,64}$/;
const MAX_QUERY_VALUE = 512;
// A reviewer's edit (every PATCH on /training is one in Nucleo): the changed fields stand beside revision and note.
const EDIT_BODY = ['revision', 'note', 'subject', 'time', 'images', 'marks', 'score', 'score_label', 'class', 'data', 'links', 'complete'];
const VALIDATION_BODY = ['revision', 'status', 'note'];

const route = (method, pattern, rest = {}) => ({ method, pattern: new RegExp(`^${pattern}$`), query: [], ...rest });
const ROUTES = [
    route('GET', '/cases'),
    route('GET', '/records', { query: LIST_QUERY, subject: true }),
    route('GET', `/records/${UUID}`),
    route('GET', `/records/${UUID}/events`, { query: ['after', 'limit'] }),
    route('GET', `/records/${UUID}/history`),
    route('GET', `/records/${UUID}/revisions/[1-9][0-9]{0,8}`),
    route('PATCH', `/records/${UUID}`, { body: EDIT_BODY, review: true }),
    route('POST', `/records/${UUID}/validation`, { body: VALIDATION_BODY, review: true })
];

const IMAGE_SHA = /^[0-9a-f]{64}$/;
const IMAGE_SIZES = [256, 512, 1024, 2048];
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/tiff'];

const MANIFEST_KEYS = ['read', 'review'];
// module.manifest.json "nucleoTraining": { "read": true, "review": true }. Only a true gives a right.
function normalizeNucleoTraining(value, moduleId) {
    const none = { read: false, review: false };
    if (value === undefined) return none;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        console.warn(`Module '${moduleId}': manifest "nucleoTraining" is present but not an object - ignoring it`);
        return none;
    }
    const odd = Object.keys(value).filter((k) => !MANIFEST_KEYS.includes(k) || typeof value[k] !== 'boolean');
    if (odd.length) console.warn(`Module '${moduleId}': ignored in manifest "nucleoTraining" ("read" and "review", true or false): ${odd.join(', ')}`);
    return { read: value.read === true, review: value.review === true };
}

// The path with its query, ready to send: { route, pathAndQuery }, or { problem } saying what is not allowed.
function readTrainingCall(method, path, query) {
    if (typeof method !== 'string' || typeof path !== 'string') return { problem: 'method and path are required' };
    const found = ROUTES.find((r) => r.method === method && r.pattern.test(path));
    if (!found) return { problem: `${method} ${path.slice(0, 200)} is not a call core allows on the training store` };
    if (query !== undefined && query !== null && (typeof query !== 'object' || Array.isArray(query))) return { problem: 'query must be an object' };
    const pairs = [];
    for (const [name, value] of Object.entries(query || {})) {
        if (value === undefined || value === null) continue;
        if (!found.query.includes(name) && !(found.subject && SUBJECT_QUERY.test(name))) {
            return { problem: `${method} ${path.slice(0, 200)} takes no query "${name.slice(0, 80)}"` };
        }
        let text = null;
        if (typeof value === 'string') text = value;
        else if (typeof value === 'bigint' || Number.isFinite(value)) text = String(value);
        else if (typeof value === 'boolean') text = String(value);   // Nucleo reads "true" and "false"
        if (text === null || text.length > MAX_QUERY_VALUE) return { problem: `query "${name.slice(0, 80)}" must be text of at most ${MAX_QUERY_VALUE} characters, a number, or true or false` };
        pairs.push(`${encodeURIComponent(name)}=${encodeURIComponent(text)}`);
    }
    return { route: found, pathAndQuery: `${path}${pairs.length ? `?${pairs.join('&')}` : ''}` };
}

// What is wrong with a request body, or null. body is what will be sent (already through JSON). A "review": true on an
// edit is let through and taken out (Nucleo's edit has no such field); anything else it could say is refused.
function readBody(found, body) {
    if (found.method === 'PATCH' && body.review === true) delete body.review;
    const other = Object.keys(body).filter((k) => !found.body.includes(k));
    return other.length ? `the body may only hold ${found.body.join(', ')} (not ${other.join(', ').slice(0, 200)})` : null;
}

module.exports = { normalizeNucleoTraining, readTrainingCall, readBody, IMAGE_SHA, IMAGE_SIZES, IMAGE_TYPES };
