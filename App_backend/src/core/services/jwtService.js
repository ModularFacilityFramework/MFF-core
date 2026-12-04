const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config/app');

/**
 * Signs a short-lived access token.
 * @param {object} payload - Should include at least { sub, username }
 * @returns {string} JWT access token
 */
function signAccessToken(payload, options = {}) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload is required to sign access token');
  }
  return jwt.sign(
    payload,
    config.jwtAccessSecret,
    {
      algorithm: 'HS256',
      expiresIn: options.expiresIn || config.jwtAccessExpiresIn,
    }
  );
}

/**
 * Signs a long-lived refresh token.
 * @param {object} payload - Should include at least { sub, username }
 * @returns {string} JWT refresh token
 */
function signRefreshToken(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload is required to sign refresh token');
  }
  return jwt.sign(
    payload,
    config.jwtRefreshSecret,
    {
      algorithm: 'HS256',
      expiresIn: config.jwtRefreshExpiresIn,
      // Every sign-in gets its own token. Without this, two made for one user within the same second were the same
      // string, and ending one sign-in ended (or hid) the other.
      jwtid: crypto.randomUUID(),
    }
  );
}

// The tokens of the half-done steps of signing in (password given, code still to come; registration, two-factor still to
// set up). Each has its own key made from the access secret, so none of them can ever be taken for an access token.
const stepKey = (purpose) => crypto.createHmac('sha256', String(config.jwtAccessSecret)).update(`mff-sign-in-step:${purpose}`).digest();
const STEPS = { mfa_pending: '10m', mfa_setup: '30m' };

function signStepToken(purpose, payload) {
  return jwt.sign({ ...payload, [purpose]: true }, stepKey(purpose), { algorithm: 'HS256', expiresIn: STEPS[purpose] });
}

function verifyStepToken(purpose, token) {
  const payload = jwt.verify(token, stepKey(purpose), { algorithms: ['HS256'] });
  if (!payload[purpose]) throw new Error('Not a token of this sign-in step');
  return payload;
}

/**
 * Verifies an access token and returns its payload.
 * @param {string} token
 * @returns {object} Decoded payload
 */
function verifyAccessToken(token) {
  const payload = jwt.verify(token, config.jwtAccessSecret, { algorithms: ['HS256'] });
  if (Object.keys(STEPS).some((purpose) => payload[purpose])) throw new jwt.JsonWebTokenError('not an access token');
  return payload;
}

/**
 * Verifies a refresh token and returns its payload.
 * @param {string} token
 * @returns {object} Decoded payload
 */
function verifyRefreshToken(token) {
  return jwt.verify(token, config.jwtRefreshSecret, { algorithms: ['HS256'] });
}

module.exports = {
  signAccessToken,
  signStepToken,
  verifyStepToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
};
