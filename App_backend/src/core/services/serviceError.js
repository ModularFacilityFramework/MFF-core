// A refusal with the HTTP status a route should answer with.
class ServiceError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// For express: runs the handler and turns a ServiceError into its status; anything else is logged and a 500.
const handled = (what, handler, logger = console) => async (req, res) => {
    try {
        await handler(req, res);
    } catch (err) {
        if (err instanceof ServiceError) return res.status(err.status).json({ error: err.message, message: err.message });
        logger.error(`${what} failed: ${err.message}`);
        return res.status(500).json({ error: `The ${what} request failed`, message: `The ${what} request failed` });
    }
    return undefined;
};

// A text field of a request: trimmed, '' for nothing, refused when it is not text or too long.
const text = (value, label, max, { required = false } = {}) => {
    if (value === undefined || value === null) value = '';
    if (typeof value !== 'string') throw new ServiceError(400, `${label} must be text`);
    const clean = value.trim();
    if (required && !clean) throw new ServiceError(400, `${label} is required`);
    if (clean.length > max) throw new ServiceError(400, `${label} can be at most ${max} characters`);
    return clean;
};

module.exports = { ServiceError, handled, text };
