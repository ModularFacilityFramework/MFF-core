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

/**
 * Verifies an access token and returns its payload.
 * @param {string} token
 * @returns {object} Decoded payload
 */
function verifyAccessToken(token) {
  return jwt.verify(token, config.jwtAccessSecret, { algorithms: ['HS256'] });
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
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
};
