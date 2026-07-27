const mariadb = require('mariadb');
require('dotenv').config();

// Create and export the database connection pool
const pool = mariadb.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 5,
    // Every id/FK column in schema.sql is BIGINT. Without this, the driver returns
    // them as native BigInt, which jwt.sign() cannot serialize and which silently
    // fails every `===` comparison against a plain JS Number (e.g. ownership checks
    // like `file.uploaded_by === req.user.id`). Safe here — no column in this schema
    // approaches Number.MAX_SAFE_INTEGER (2^53).
    bigIntAsNumber: true,
    insertIdAsNumber: true
});

module.exports = pool;
