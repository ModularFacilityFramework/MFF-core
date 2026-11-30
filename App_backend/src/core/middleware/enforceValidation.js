// express-validator's rules (body(), param() ...) only note what is wrong with a request. Nothing is refused unless
// this follows them. `messages` maps a field to the sentence the person reads; the sent value is never echoed back.
const { validationResult } = require('express-validator');

const enforceValidation = (messages = {}) => (req, res, next) => {
    const errors = validationResult(req);
    if (errors.isEmpty()) return next();
    const fields = [...new Set(errors.array().map((e) => e.path))];
    const message = fields.map((f) => messages[f] || `Check the field "${f}".`).join(' ');
    return res.status(400).json({ success: false, message, fields });
};

module.exports = enforceValidation;
