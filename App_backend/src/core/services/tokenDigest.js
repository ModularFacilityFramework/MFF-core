// Refresh tokens are kept only as a digest: what is in the database (or a backup of it) signs nobody in.
const crypto = require('crypto');

const tokenDigest = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

// Rows written before this held the token itself (a JWT, which starts "eyJ"). Turning them into digests keeps everyone
// signed in. Safe to run at every start.
async function digestStoredTokens(db) {
    await db.query("UPDATE core_refresh_tokens SET token = SHA2(token, 256) WHERE token LIKE 'eyJ%'");
}

module.exports = { tokenDigest, digestStoredTokens };
