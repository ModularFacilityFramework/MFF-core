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
