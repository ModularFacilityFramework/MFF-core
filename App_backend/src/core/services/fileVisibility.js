// Which uploaded files a person may see, the same rule everywhere: their own, those shared with one of their roles,
// what an active announcement shows, and everything for administrators and developers.
const FILE_ADMIN_ROLES = ['administrator', 'developer'];

const seesEveryFile = (user) => (user?.roles || []).some((role) => FILE_ADMIN_ROLES.includes(role));

// A WHERE condition on core_file_uploads (under the given alias) and its parameters.
function visibleFilesSql(user, alias = 'f') {
    if (seesEveryFile(user)) return { sql: '1 = 1', params: [] };
    const roles = user?.roles || [];
    const shared = roles.length
        ? ` OR EXISTS (SELECT 1 FROM core_file_roles fr WHERE fr.file_id = ${alias}.id AND fr.role IN (${roles.map(() => '?').join(',')}))`
        : '';
    return {
        sql: `(${alias}.uploaded_by = ?${shared}
            OR EXISTS (SELECT 1 FROM core_announcements a WHERE a.status = 'active' AND a.image_file_id = ${alias}.id)
            OR EXISTS (SELECT 1 FROM core_announcement_files af JOIN core_announcements a ON a.id = af.announcement_id
                       WHERE a.status = 'active' AND af.file_id = ${alias}.id))`,
        params: [user?.id, ...roles]
    };
}

module.exports = { FILE_ADMIN_ROLES, seesEveryFile, visibleFilesSql };
