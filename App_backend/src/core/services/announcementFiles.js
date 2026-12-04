// Files attached to an announcement (core_announcement_files -> core_file_uploads, so they are stored and encrypted like
// every upload). schema.sql is the source of truth for new installs; ensureAnnouncementFilesSchema() gives a deployment
// that predates it the same table at startup. "db" is anything with query(sql, params): the pool or a connection.

const MAX_ATTACHMENTS = 10;

const CREATE_TABLE = `
    CREATE TABLE IF NOT EXISTS core_announcement_files (
        announcement_id BIGINT NOT NULL,
        file_id BIGINT NOT NULL,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (announcement_id, file_id),
        KEY idx_announcement_files_file (file_id),
        CONSTRAINT fk_announcement_files_announcement FOREIGN KEY (announcement_id) REFERENCES core_announcements(id) ON DELETE CASCADE,
        CONSTRAINT fk_announcement_files_file FOREIGN KEY (file_id) REFERENCES core_file_uploads(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

async function ensureAnnouncementFilesSchema(db) {
    await db.query(CREATE_TABLE);
}

// Each announcement gets .attachments: [{ id, file_name, original_name, file_type, file_size }], in the order given.
async function withAttachments(db, announcements) {
    const list = announcements.map((a) => ({ ...a, attachments: [] }));
    if (!list.length) return list;
    const rows = await db.query(
        `SELECT af.announcement_id, f.id, f.file_name, f.original_name, f.file_type, f.file_size
         FROM core_announcement_files af JOIN core_file_uploads f ON f.id = af.file_id
         WHERE af.announcement_id IN (${list.map(() => '?').join(',')})
         ORDER BY af.sort_order, f.id`,
        list.map((a) => a.id)
    );
    const byId = new Map(list.map((a) => [Number(a.id), a]));
    for (const { announcement_id: owner, ...file } of rows) byId.get(Number(owner))?.attachments.push(file);
    return list;
}

// What a request's attachment_ids says: undefined = leave them as they are; otherwise a clean list of file ids.
// -> { ids } | { error } | { error, missing: [ids that are no file] }
async function readAttachmentIds(db, value) {
    if (value === undefined) return { ids: undefined };
    if (!Array.isArray(value) || value.some((v) => !Number.isInteger(v) || v <= 0)) return { error: 'attachment_ids must be a list of file ids' };
    const ids = [...new Set(value)];
    if (ids.length > MAX_ATTACHMENTS) return { error: `An announcement can have at most ${MAX_ATTACHMENTS} files` };
    if (!ids.length) return { ids };
    const found = await db.query(`SELECT id FROM core_file_uploads WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    const known = new Set(found.map((r) => Number(r.id)));
    const missing = ids.filter((id) => !known.has(id));
    return missing.length ? { error: 'An attached file no longer exists', missing } : { ids };
}

async function setAttachments(db, announcementId, ids) {
    await db.query('DELETE FROM core_announcement_files WHERE announcement_id = ?', [announcementId]);
    for (let i = 0; i < ids.length; i += 1) {
        await db.query('INSERT INTO core_announcement_files (announcement_id, file_id, sort_order) VALUES (?, ?, ?)', [announcementId, ids[i], i]);
    }
}

// An announcement is for everyone, so what an active one shows (its picture, its attachments) may be downloaded by
// every signed-in user. Never throws: if it cannot be told, the answer is no (the ordinary file rules still apply).
async function isShownByActiveAnnouncement(db, fileId) {
    try {
        const picture = await db.query("SELECT 1 FROM core_announcements WHERE status = 'active' AND image_file_id = ? LIMIT 1", [fileId]);
        if (picture.length) return true;
        const attached = await db.query(
            `SELECT 1 FROM core_announcement_files af JOIN core_announcements a ON a.id = af.announcement_id
             WHERE a.status = 'active' AND af.file_id = ? LIMIT 1`,
            [fileId]
        );
        return attached.length > 0;
    } catch (_) {
        return false;
    }
}

module.exports = {
    MAX_ATTACHMENTS, CREATE_TABLE,
    ensureAnnouncementFilesSchema, withAttachments, readAttachmentIds, setAttachments, isShownByActiveAnnouncement
};
