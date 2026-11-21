// Job position of a user (PhD student, Postdoc, ...), used by the Users form and the Job Roles pie. Stored the same
// clean way roles are: a lookup table (setup_job_positions) and a FK on the user (setup_users.job_position_id),
// not a free-text column and not an ENUM. An ENUM cannot be extended later (the schema sync only ever adds
// columns, never alters one), a lookup table can simply gain a row, and a typo can never create a new "position".
// schema.sql is the source of truth for new installs; ensureJobPositionsSchema() gives a deployment that predates
// this the same shape at startup (idempotent, like the role backfill), so a plain `git pull` + restart is enough.

// The facility's established list (taken from the previous app's users.job_position values).
const DEFAULT_JOB_POSITIONS = [
    'PhD student', 'Master student', 'PI', 'Staff', 'Postdoc', 'Senior Postdoc',
    'RA', 'SRA', 'Technician', 'SO', 'SSO', 'Other'
];

async function ensureJobPositionsSchema(pool) {
    const conn = await pool.getConnection();
    try {
        await conn.query(`
            CREATE TABLE IF NOT EXISTS setup_job_positions (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(100) NOT NULL,
                sort_order INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uq_job_position (name)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        `);
        for (let i = 0; i < DEFAULT_JOB_POSITIONS.length; i += 1) {
            await conn.query('INSERT IGNORE INTO setup_job_positions (name, sort_order) VALUES (?, ?)', [DEFAULT_JOB_POSITIONS[i], i + 1]);
        }
        const cols = await conn.query(
            "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'setup_users' AND COLUMN_NAME = 'job_position_id'"
        );
        let added = false;
        if (cols.length === 0) {
            await conn.query('ALTER TABLE setup_users ADD COLUMN job_position_id BIGINT NULL, ADD KEY idx_job_position_id (job_position_id)');
            added = true;
            try {
                await conn.query(
                    'ALTER TABLE setup_users ADD CONSTRAINT fk_users_job_position FOREIGN KEY (job_position_id) REFERENCES setup_job_positions(id) ON DELETE SET NULL'
                );
            } catch (_) { /* the column works without the constraint; the PUT handler validates the id anyway */ }
        }
        return { addedColumn: added };
    } finally {
        conn.release();
    }
}

async function listJobPositions(pool) {
    const conn = await pool.getConnection();
    try {
        const rows = await conn.query('SELECT id, name FROM setup_job_positions ORDER BY sort_order, name');
        return rows.map((r) => ({ id: Number(r.id), name: r.name }));
    } finally {
        conn.release();
    }
}

// The marker core has for "this person is a PI": their job position is the one named "PI" (case-insensitive).
// There is no separate is_pi column; the position list is the single source. coreApi.listUsers() and
// GET /groups/pi-candidates expose it as `is_pi`.
const PI_JOB_POSITION = 'PI';
const isPiPosition = (name) => String(name || '').trim().toLowerCase() === PI_JOB_POSITION.toLowerCase();

module.exports = { ensureJobPositionsSchema, listJobPositions, DEFAULT_JOB_POSITIONS, PI_JOB_POSITION, isPiPosition };
