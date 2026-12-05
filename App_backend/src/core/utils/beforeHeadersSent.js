// Run `adjust(res)` at the last moment before an answer's headers leave, whatever set them and however: setHeader, or
// headers handed straight to writeHead (a proxy does that). Those are put on the response first, so `adjust` sees all.
function beforeHeadersSent(res, adjust) {
    const writeHead = res.writeHead;
    res.writeHead = function writeHeadAdjusted(status, reason, headers) {
        const message = typeof reason === 'string' ? reason : undefined;
        const given = message === undefined ? reason : headers;
        if (Array.isArray(given)) {
            // [name, value, name, value ...] or [[name, value] ...]; a repeated name keeps every value
            const pairs = Array.isArray(given[0]) ? given : given.reduce((all, v, i) => (i % 2 ? all : [...all, [v, given[i + 1]]]), []);
            for (const [name] of pairs) this.removeHeader(name);
            for (const [name, value] of pairs) this.appendHeader(name, value);
        } else if (given) {
            for (const [name, value] of Object.entries(given)) if (value !== undefined) this.setHeader(name, value);
        }
        adjust(this);
        return message === undefined ? writeHead.call(this, status) : writeHead.call(this, status, message);
    };
}

module.exports = { beforeHeadersSent };
