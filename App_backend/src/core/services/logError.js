// One way for a service to put a failure into the server log. The logger needs the app's configuration, so it is
// loaded only here, and a failure to log never replaces the failure being reported.
function logError(fields, message) {
    try {
        require('./logger').logger.error(fields, message);
    } catch (_) {
        console.error(message, JSON.stringify(fields));
    }
}

module.exports = { logError };
