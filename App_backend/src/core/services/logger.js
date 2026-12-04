const pino = require('pino');
const pinoHttp = require('pino-http');
const config = require('../config/app');

// Base logger
const isProd = config.nodeEnv === 'production';
let transport;
if (!isProd) {
  try {
    // Only enable pretty transport if pino-pretty is available
    require.resolve('pino-pretty');
    transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:dd/mm/yyyy HH:MM:ss.l o',   // day month year ("mm" month, "MM" minutes)
        singleLine: true,
      },
    };
  } catch (_) {
    transport = undefined; // fall back to JSON logs if pino-pretty isn't installed
  }
}
const logger = pino({
  level: process.env.LOG_LEVEL || (isProd ? 'info' : 'debug'),
  transport,
});

// A credential may arrive in a query string - core's access token (?token=, for <img>/<a> URLs) or a module's own
// one-time ?ticket= / ?token= on its proxy: none of them may reach the log.
const redactUrl = (url) => (typeof url === 'string'
  ? url.replace(/([?&](?:token|ticket)=)[^&#]*/gi, '$1[redacted]').replace(/(\/verify-reset-token\/)[^/?#]+/gi, '$1[redacted]')
      // a secret as a path segment: a password-reset token, or the long hex ticket of a module's report/download link
      .replace(/\/[0-9a-f]{32,}(?=[/?#]|$)/gi, '/[redacted]')
  : url);

// HTTP request logger middleware factory (to match usage: requestLogger())
function requestLogger() {
  return pinoHttp({
    logger,
    customLogLevel: function (req, res, err) {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    serializers: {
      err: pino.stdSerializers.err,
      req(req) {
        return {
          method: req.method,
          url: redactUrl(req.url),
          remoteAddress: req.socket && req.socket.remoteAddress,
          remotePort: req.socket && req.socket.remotePort,
          id: req.id,
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  });
}

// Optional: child logger by module name
function getLogger(name) {
  if (!name) return logger;
  return logger.child({ module: name });
}

module.exports = {
  logger,
  requestLogger,
  redactUrl,
  getLogger,
};
