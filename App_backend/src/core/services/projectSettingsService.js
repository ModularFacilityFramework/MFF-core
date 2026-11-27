// The one facility-wide setting about projects, in core_settings:
//   projects.members_may_create  - may someone who already has a project create more? Default yes.
//                                  (Administrators and developers always may; someone with no project never may.)
// The table is created on the first change (as core_page_state is), so an updated deployment needs no extra step; until
// then the default is read.

const KEY = 'projects.members_may_create';
const missingTable = (err) => !!err && (err.code === 'ER_NO_SUCH_TABLE' || err.errno === 1146);

function createProjectSettingsService({ run }) {
    async function getMembersMayCreate() {
        try {
            const rows = await run('SELECT setting_value FROM core_settings WHERE setting_key = ?', [KEY]);
            return rows.length ? rows[0].setting_value !== '0' : true;
        } catch (err) {
            if (missingTable(err)) return true;
            throw err;
        }
    }

    async function setMembersMayCreate(value, byUserId) {
        await run(`CREATE TABLE IF NOT EXISTS core_settings (
          setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
          setting_value VARCHAR(255) NOT NULL,
          updated_by BIGINT NULL,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`, []);
        await run(
            `INSERT INTO core_settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)`,
            [KEY, value ? '1' : '0', byUserId || null]
        );
        return !!value;
    }

    return { getMembersMayCreate, setMembersMayCreate };
}

module.exports = { createProjectSettingsService };
