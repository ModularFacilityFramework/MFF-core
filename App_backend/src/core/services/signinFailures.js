// Failed sign-ins, counted per day for the daily report: a number only, no names or addresses. Never gets in the way of
// signing in.
const { toIsoDate } = require('../utils/dates');

async function recordSigninFailure(pool, at = new Date()) {
    try {
        await pool.query('INSERT INTO core_signin_failures (day, failures) VALUES (?, 1) ON DUPLICATE KEY UPDATE failures = failures + 1', [toIsoDate(at)]);
    } catch (_) { /* the count is not worth failing a request */ }
}

module.exports = { recordSigninFailure };
