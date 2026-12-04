// Who the facility's e-mails go to (Preferences -> Notifications). The lists are facility settings kept in columns of
// setup_user_preferences, so only rows belonging to someone who may manage users count, and only they may write them.
const RECIPIENT_COLUMNS = ['ticket_notification_user_ids', 'project_info_user_ids', 'user_management_user_ids'];
const RECIPIENT_MANAGER_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff'];

const mayManageRecipients = (user) => (user?.roles || []).some((role) => RECIPIENT_MANAGER_ROLES.includes(role));

const idList = (value) => String(value || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);

// The ids picked in one list, without repeats.
async function recipientIds(db, column) {
    if (!RECIPIENT_COLUMNS.includes(column)) throw new Error(`Unknown recipient list: ${column}`);
    const rows = await db.query(
        `SELECT p.${column} AS ids FROM setup_user_preferences p
         WHERE p.${column} IS NOT NULL AND p.${column} <> '' AND EXISTS (
             SELECT 1 FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id
             WHERE ur.user_id = p.user_id AND r.role IN (${RECIPIENT_MANAGER_ROLES.map(() => '?').join(',')}))`,
        RECIPIENT_MANAGER_ROLES
    );
    return [...new Set((rows || []).flatMap((row) => idList(row.ids)))];
}

// The list is one for the whole facility: the writer's row holds it, every other row is emptied.
async function saveRecipients(db, userId, column, value) {
    if (!RECIPIENT_COLUMNS.includes(column)) throw new Error(`Unknown recipient list: ${column}`);
    const ids = [...new Set(idList(value))];
    await db.query(`UPDATE setup_user_preferences SET ${column} = NULL WHERE user_id <> ?`, [userId]);
    await db.query(`UPDATE setup_user_preferences SET ${column} = ? WHERE user_id = ?`, [ids.join(',') || null, userId]);
}

module.exports = { RECIPIENT_COLUMNS, RECIPIENT_MANAGER_ROLES, mayManageRecipients, recipientIds, saveRecipients };
