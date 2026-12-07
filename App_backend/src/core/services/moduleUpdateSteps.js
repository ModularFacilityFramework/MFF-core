// A module's own update step: work the module does once its new code is running, after an Install / Update /
// "Update all" that touched it (coreApi.registerUpdateStep, bound to the module by moduleLoader.js). The module's new
// code only exists after the restart, so moduleFinalizeJob.js calls the step then, and the job is not finished before
// the step is.
//   step({ from, to, log }) -> { message?, failed?: [{ item, error }] }
// from / to: the module's commit before and after (null when unknown, "from" on an install). Throwing = it failed.
const TIMEOUT_MS = 30 * 60 * 1000;
const MAX_FAILED = 500;

const line = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function normalize(result) {
    const given = result && typeof result === 'object' ? result : {};
    const failed = (Array.isArray(given.failed) ? given.failed : []).slice(0, MAX_FAILED).map((f) => (
        typeof f === 'string' ? { item: line(f, 200), error: '' } : { item: line(f && f.item, 200), error: line(f && f.error, 300) }
    ));
    const total = Array.isArray(given.failed) ? given.failed.length : 0;
    return { message: line(given.message, 500), failed, failedCount: total };
}

function createUpdateSteps({ timeoutMs = TIMEOUT_MS } = {}) {
    const steps = new Map();

    function register(moduleId, step) {
        if (typeof step !== 'function') throw new Error('registerUpdateStep: the step must be a function');
        steps.set(moduleId, step);
    }

    const unregisterModule = (moduleId) => { steps.delete(moduleId); };
    const has = (moduleId) => steps.has(moduleId);

    // Resolves { message, failed, failedCount }; rejects when the step throws or takes longer than the limit.
    async function run(moduleId, { from = null, to = null, log = () => {} } = {}) {
        const step = steps.get(moduleId);
        if (!step) throw new Error('it has no update step');
        let timer;
        try {
            return normalize(await Promise.race([
                Promise.resolve().then(() => step({ from, to, log: (text) => log(line(text, 400)) })),
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(new Error(`it did not finish within ${Math.round(timeoutMs / 60000)} minutes`)), timeoutMs);
                })
            ]));
        } finally {
            clearTimeout(timer);
        }
    }

    return { register, unregisterModule, has, run };
}

let instance;
const getUpdateSteps = () => (instance = instance || createUpdateSteps());

module.exports = { createUpdateSteps, getUpdateSteps };
