// coreApi.notify(userIdOrIds, { title, message, link, cc, extraTo }) - a module telling people something happened (a project
// request was approved, a job finished). Each person gets a row in core_notifications and an e-mail. Only active
// accounts that can log in are told. Never throws: a notification must not undo the work it reports.
//
// Without cc, each person gets an e-mail of their own ("Hello <first name>,"). With cc (any value, [] included), ONE
// e-mail goes to everyone: the first list in To, the cc list in Cc, so each recipient sees all the addresses. A person
// in both lists is in To only. The module never sees an address; core takes them from the user ids.
// extraTo: up to 20 plain e-mail addresses of people with NO account (a cryoSPARC user given a project, say). They go
// into To of the same single e-mail (so extraTo makes the e-mail a shared one, with or without cc), are checked like an
// account's address (malformed ones are dropped and counted), appear once whatever else lists them, and get no
// core_notifications row. The answer then also carries extraEmailed and extraDropped; the addresses are never logged
// or returned.
const { buildFrontendUrl, escapeHtml, linkHtml, linkText } = require('../utils/emailLinks');

const MAX_RECIPIENTS = 200;
const MAX_EXTRA_TO = 20;
const MAX_ADDRESS = 254;
const MAX_TITLE = 200;
const MAX_MESSAGE = 4000;
const ADDRESS = /^[^\s@,;<>"'`]+@[^\s@,;<>"'`]+\.[^\s@,;<>"'`]+$/;

// Only a path inside this app, never another site.
const appPath = (v) => (typeof v === 'string' && /^\/(?![/\\])/.test(v) && !/[\u0000-\u001f]/.test(v) ? v : null);

// The message as e-mail: the HTML part turns every http(s) URL into a link (escaped; a "*" or any other character of
// the URL stays in the href), and the plain-text part has the same URL as it is. Punctuation that ends a sentence
// ("." "," ")" ...) is not part of the URL.
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
function urlEnd(raw) {
    let url = raw;
    for (;;) {
        const last = url.slice(-1);
        const unbalanced = (open, close) => last === close && url.split(close).length > url.split(open).length;
        if (/[.,;:!?]/.test(last) || unbalanced('(', ')') || unbalanced('[', ']') || unbalanced('{', '}')) url = url.slice(0, -1);
        else return url;
    }
}
function messageHtml(message) {
    let out = '';
    let at = 0;
    for (const match of message.matchAll(URL_IN_TEXT)) {
        const url = urlEnd(match[0]);
        let valid = url.length <= 2000;
        try { valid = valid && /^https?:$/.test(new URL(url).protocol); } catch (_) { valid = false; }
        if (!valid) continue;
        out += escapeHtml(message.slice(at, match.index)) + `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`;
        at = match.index + url.length;
    }
    return (out + escapeHtml(message.slice(at))).replace(/\r?\n/g, '<br>');
}

const cleanIds = (v) => [...new Set((Array.isArray(v) ? v : [v]).map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0);

function createModuleNotifyService({ run, sendEmail, logger = console }) {
    async function notify(moduleId, userIdOrIds, { title, message, link, cc, extraTo } = {}) {
        let extraDropped = 0;
        let extraCount = 0;
        const hasExtraOption = extraTo !== undefined && extraTo !== null;
        const result = (ok, notified, emailed, error = null, extraEmailed = 0) => ({
            ok, notified, emailed, error, ...(hasExtraOption ? { extraEmailed, extraDropped } : {})
        });
        try {
            const toIds = cleanIds(userIdOrIds);
            // The extra addresses: trimmed, valid ones only, each once (case-insensitive).
            const extra = [];
            if (hasExtraOption) {
                const given = Array.isArray(extraTo) ? extraTo : [extraTo];
                if (given.length > MAX_EXTRA_TO) return result(false, 0, 0, `At most ${MAX_EXTRA_TO} extra e-mail addresses`);
                const seenExtra = new Set();
                for (const item of given) {
                    const address = typeof item === 'string' ? item.trim() : '';
                    const key = address.toLowerCase();
                    if (!address || address.length > MAX_ADDRESS || !ADDRESS.test(address)) { extraDropped += 1; continue; }
                    if (seenExtra.has(key)) continue;
                    seenExtra.add(key);
                    extra.push(address);
                }
                extraCount = extra.length;
            }
            const shared = (cc !== undefined && cc !== null) || extra.length > 0;
            const ccIds = (cc !== undefined && cc !== null) ? cleanIds(cc).filter((id) => !toIds.includes(id)) : [];
            if (!toIds.length && !extra.length) return result(false, 0, 0, 'No user to notify');
            if (toIds.length + ccIds.length > MAX_RECIPIENTS) return result(false, 0, 0, `At most ${MAX_RECIPIENTS} people at once`);
            const cleanTitle = String(title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_TITLE);
            if (!cleanTitle) return result(false, 0, 0, 'A title is required');
            const cleanMessage = String(message || '').trim().slice(0, MAX_MESSAGE);
            const path = link === undefined || link === null || link === '' ? null : appPath(link);
            if (link && !path) return result(false, 0, 0, 'The link must be a path inside the app, starting with "/"');

            const allIds = [...toIds, ...ccIds];
            const found = allIds.length ? await run(
                `SELECT id, email, first_name FROM setup_users
                 WHERE id IN (${allIds.map(() => '?').join(', ')}) AND status = 'active' AND account_type = 'standard'`,
                allIds
            ) : [];
            const users = found.slice().sort((a, b) => allIds.indexOf(Number(a.id)) - allIds.indexOf(Number(b.id)));
            const payload = JSON.stringify({ title: cleanTitle, message: cleanMessage, link: path, module_id: moduleId });
            const body = cleanMessage || cleanTitle;
            const openUrl = path ? buildFrontendUrl(path) : '';
            const text = `<p>${messageHtml(body)}</p>` + (path ? linkHtml('Open', openUrl) : '');
            const plain = `${body}\n` + (path ? linkText('Open', openUrl) : '');
            let notified = 0;
            let emailed = 0;
            for (const user of users) {
                await run('INSERT INTO core_notifications (user_id, type, payload_json) VALUES (?, ?, ?)',
                    [user.id, `module:${moduleId}`.slice(0, 64), payload]);
                notified += 1;
                if (shared || !user.email) continue;
                try {
                    await sendEmail({ to: user.email, subject: cleanTitle, html: `<p>Hello ${escapeHtml(user.first_name || '')},</p>` + text, text: `Hello ${String(user.first_name || '').replace(/[\r\n]+/g, ' ')},\n\n${plain}` });
                    emailed += 1;
                } catch (err) {
                    logger.error(`notify (${moduleId}): e-mail to user ${user.id} failed: ${err.message}`);
                }
            }
            let extraEmailed = 0;
            if (shared) {
                const sent = await sendShared({ moduleId, users, toIds, extra, cleanTitle, text, plain });
                emailed = sent.accepted;
                extraEmailed = sent.extraAccepted;
            }
            return result(true, notified, emailed, null, extraEmailed);
        } catch (err) {
            logger.error(`notify (${moduleId}) failed: ${err.message}`);
            return result(false, 0, 0, 'Could not send the notification');
        }
    }

    // One message for everyone; returns how many addresses the mail server accepted (0 when it failed).
    // (and, when the mail server says which addresses it took, how many of the extra ones those were.)
    async function sendShared({ moduleId, users, toIds, extra = [], cleanTitle, text, plain }) {
        const none = { accepted: 0, extraAccepted: 0 };
        const seen = new Set();
        const take = (list) => list.map((u) => String(u.email || '').trim()).filter((address) => {
            const key = address.toLowerCase();
            if (!ADDRESS.test(address) || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        const accountTo = take(users.filter((u) => toIds.includes(Number(u.id))));
        const extraTo = take(extra.map((address) => ({ email: address })));   // after the accounts: an account's address counts once
        let to = [...accountTo, ...extraTo];
        let cc = take(users.filter((u) => !toIds.includes(Number(u.id))));
        if (!to.length) { to = cc; cc = []; }          // a message needs someone in To
        if (!to.length) return none;
        const extraKeys = new Set(extraTo.map((a) => a.toLowerCase()));
        try {
            const sent = await sendEmail({ to, ...(cc.length ? { cc } : {}), subject: cleanTitle, html: `<p>Hello,</p>` + text, text: `Hello,\n\n${plain}` });
            const took = sent && Array.isArray(sent.accepted) ? sent.accepted.map((a) => String((a && a.address) || a).trim().toLowerCase()) : null;
            const accepted = took ? took.length : to.length + cc.length;
            const extraAccepted = took ? took.filter((a) => extraKeys.has(a)).length : extraKeys.size;
            if (sent && Array.isArray(sent.rejected) && sent.rejected.length) logger.error(`notify (${moduleId}): the mail server refused ${sent.rejected.length} address(es)`);
            return { accepted, extraAccepted };
        } catch (err) {
            logger.error(`notify (${moduleId}): the shared e-mail failed: ${err.message}`);
            return none;
        }
    }

    return { notify };
}

// coreApi.hasPage(userOrId, pageKey) / coreApi.listPageUsers(pageKey): the non-middleware form of requirePage, for a
// module's own declared pages only. For deciding who to tell, and what to show.
function createModulePagesService({ run, loadUserById, canAccessPage, pageLevel: levelOn, getDeclaredPageKeys, logger = console }) {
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

    async function pageLevel(moduleId, userOrId, pageKey) {
        try {
            if (!declared(moduleId, pageKey)) return 'none';
            if (userOrId && typeof userOrId === 'object') return userOrId.id ? await levelOn(userOrId, moduleId, pageKey) : 'none';
            if (!(await run(`${ACTIVE} AND id = ?`, [Number(userOrId) || 0])).length) return 'none';
            const user = await loadUserById(userOrId);
            return user ? await levelOn(user, moduleId, pageKey) : 'none';
        } catch (err) {
            logger.error(`pageLevel (${moduleId}) failed: ${err.message}`);
            return 'none';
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

    return { hasPage, pageLevel, listPageUsers };
}

module.exports = { createModuleNotifyService, createModulePagesService };
