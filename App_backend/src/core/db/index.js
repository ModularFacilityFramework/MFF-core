const pool = require('../config/database');

/**
 * Simple DB abstraction layer over MariaDB pool
 */
const db = {
  /**
   * Run a query using a pooled connection
   * @param {string} sql
   * @param {Array} params
   * @returns {Promise<any>}
   */
  async query(sql, params = []) {
    const conn = await pool.getConnection();
    try {
      const result = await conn.query(sql, params);
      return result;
    } finally {
      conn.release();
    }
  },

  /**
   * Obtain a raw connection from pool
   */
  async getConnection() {
    return pool.getConnection();
  },

  /**
   * Execute a function within a transaction.
   * The callback receives a connection bound to the transaction.
   * Commits on success, rolls back on error.
   * @template T
   * @param {(conn:any)=>Promise<T>} fn
   * @returns {Promise<T>}
   */
  async transaction(fn) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const out = await fn(conn);
      await conn.commit();
      return out;
    } catch (err) {
      try { await conn.rollback(); } catch (_) {}
      throw err;
    } finally {
      conn.release();
    }
  }
};

module.exports = db;
