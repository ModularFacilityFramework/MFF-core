// coreApi.notify(userIdOrIds, { title, message, link }) - a module telling people something happened (a project
// request was approved, a job finished). Each person gets an e-mail and a row in core_notifications. Only active
// accounts that can log in are told. Never throws: a notification must not undo the work it reports.
const { buildFrontendUrl, escapeHtml, linkHtml } = require('../utils/emailLinks');

const MAX_RECIPIENTS = 200;
const MAX_TITLE = 200;
const MAX_MESSAGE = 4000;

// Only a path inside this app, never another site.
const appPath = (v) => (typeof v === 'string' && /^\/(?![/\\])/.test(v) && !/[\u0000-\u001f]/.test(v) ? v : null);

function createModuleNotifyService({ run, sendEmail, logger = console }) {
    async function notify(moduleId, userIdOrIds, { title, message, link } = {}) {
        const result = (ok, notified, emailed, error = null) => ({ ok, notified, emailed, error });
        try {
            const ids = [...new Set((Array.isArray(userIdOrIds) ? userIdOrIds : [userIdOrIds]).map(Number))]
                .filter((n) => Number.isSafeInteger(n) && n > 0);
            if (!ids.length) return result(false, 0, 0, 'No user to notify');
            if (ids.length > MAX_RECIPIENTS) return result(false, 0, 0, `At most ${MAX_RECIPIENTS} people at once`);
            const cleanTitle = String(title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_TITLE);
            if (!cleanTitle) return result(false, 0, 0, 'A title is required');
            const cleanMessage = String(message || '').trim().slice(0, MAX_MESSAGE);
            const path = link === undefined || link === null || link === '' ? null : appPath(link);
            if (link && !path) return result(false, 0, 0, 'The link must be a path inside the app, starting with "/"');

            const users = await run(
                `SELECT id, email, first_name FROM setup_users
                 WHERE id IN (${ids.map(() => '?').join(', ')}) AND status = 'active' AND account_type = 'standard'`,
                ids
            );
            const payload = JSON.stringify({ title: cleanTitle, message: cleanMessage, link: path, module_id: moduleId });
            let notified = 0;
            let emailed = 0;
            for (const user of users) {
                await run('INSERT INTO core_notifications (user_id, type, payload_json) VALUES (?, ?, ?)',
                    [user.id, `module:${moduleId}`.slice(0, 64), payload]);
                notified += 1;
                if (!user.email) continue;
                try {
                    await sendEmail({
                        to: user.email,
                        subject: cleanTitle,
                        html: `<p>Hello ${escapeHtml(user.first_name || '')},</p>`
                            + `<p>${escapeHtml(cleanMessage || cleanTitle).replace(/\n/g, '<br>')}</p>`
                            + (path ? linkHtml('Open', buildFrontendUrl(path)) : '')
                    });
                    emailed += 1;
                } catch (err) {
                    logger.error(`notify (${moduleId}): e-mail to user ${user.id} failed: ${err.message}`);
                }
            }
            return result(true, notified, emailed);
        } catch (err) {
            logger.error(`notify (${moduleId}) failed: ${err.message}`);
            return result(false, 0, 0, 'Could not send the notification');
        }
    }

    return { notify };
}

// coreApi.hasPage(userOrId, pageKey) / coreApi.listPageUsers(pageKey): the non-middleware form of requirePage, for a
// module's own declared pages only. For deciding who to tell, and what to show.
function createModulePagesService({ run, loadUserById, canAccessPage, getDeclaredPageKeys, logger = console }) {
    const declared = (moduleId, pageKey) => getDeclaredPageKeys(moduleId).includes(pageKey);
    const ACTIVE = "SELECT id, username, first_name, last_name, email FROM setup_users WHERE status = 'active' AND account_type = 'standard'";

    async function hasPage(moduleId, userOrId, pageKey) {
        try {
            if (!declared(moduleId, pageKey)) return false;
            if (userOrId && typeof userOrId === 'object') {
                return userOrId.id ? (await canAccessPage(userOrId, moduleId, pageKey)) === true : false;
            }
            const rows = await run(`${ACTIVE} AND id = ?`, [Number(userOrId) || 0]);
            if (!rows.length) return false;
            const user = await loadUserById(userOrId);
            return user ? (await canAccessPage(user, moduleId, pageKey)) === true : false;
        } catch (err) {
            logger.error(`hasPage (${moduleId}) failed: ${err.message}`);
            return false;
        }
    }

    async function listPageUsers(moduleId, pageKey) {
        try {
            if (!declared(moduleId, pageKey)) return [];
            const allowed = [];
            for (const row of await run(`${ACTIVE} ORDER BY first_name, last_name, username`, [])) {
                const user = await loadUserById(row.id);
                if (user && (await canAccessPage(user, moduleId, pageKey)) === true) {
                    allowed.push({ id: Number(row.id), username: row.username, first_name: row.first_name, last_name: row.last_name, email: row.email });
                }
            }
            return allowed;
        } catch (err) {
            logger.error(`listPageUsers (${moduleId}) failed: ${err.message}`);
            return [];
        }
    }

    return { hasPage, listPageUsers };
}

module.exports = { createModuleNotifyService, createModulePagesService };
