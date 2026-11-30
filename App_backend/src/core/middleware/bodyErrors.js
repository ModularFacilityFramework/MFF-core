// A request body that the JSON parser refuses is the sender's mistake: it is answered 400 / 413 / 415 with what is wrong,
// not 500. This runs in front of core's final error handler, and for a second reason: the parser's error carries the
// WHOLE raw body (err.body) and its message quotes part of it, so neither may be logged or sent on - a badly formed
// sign-in request would otherwise put its password into the log.
const CALLER_HEADER = 'x-mff-calling-module';   // set by coreApi.callModule; anyone can send it, so it is only logged

// body-parser's error types
const BODY_ERRORS = new Set([
    'entity.parse.failed', 'entity.too.large', 'entity.verify.failed', 'encoding.unsupported', 'charset.unsupported',
    'request.aborted', 'request.size.invalid', 'parameters.too.many', 'querystring.parse.rangeError'
]);

const size = (bytes) => (bytes >= 1048576 && bytes % 1048576 === 0 ? `${bytes / 1048576} MB` : `${bytes} bytes`);

function messageFor(err) {
    if (err.type === 'entity.parse.failed') return 'The request body is not valid JSON. It must be a JSON object or list, turned into JSON once (not text that already is JSON).';
    if (err.type === 'entity.too.large') return `The request body is too large${Number.isFinite(err.limit) ? ` (the limit is ${size(err.limit)})` : ''}.`;
    if (err.type === 'charset.unsupported' || err.type === 'encoding.unsupported') return 'The character set or compression of the request body is not supported.';
    return 'The request body could not be read.';
}

function createBodyErrorHandler({ logger, redactUrl }) {
    return (err, req, res, next) => {
        if (!err || !BODY_ERRORS.has(err.type) || !(err.status >= 400 && err.status < 500) || res.headersSent) return next(err);
        const claimed = req.headers[CALLER_HEADER];
        const callingModule = typeof claimed === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(claimed) ? claimed : undefined;
        const message = messageFor(err);
        logger.warn({
            method: req.method, route: redactUrl(req.originalUrl), status: err.status, reason: err.type, callingModule,
            contentType: req.headers['content-type'], contentLength: req.headers['content-length']
        }, `request body refused${callingModule ? ` (called by module '${callingModule}')` : ''}: ${message}`);
        return res.status(err.status).json({ success: false, message, error: message, code: err.type });
    };
}

module.exports = { createBodyErrorHandler, CALLER_HEADER };
