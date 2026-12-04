// User feedback (core_feedback): stored, sent to the support staff by e-mail, answered by them.
// An anonymous message is stored with NO user: nothing in the database says who wrote it.
// schema.sql is the source of truth for new installs; ensureFeedbackSchema() brings an older deployment up at startup.
const { ServiceError, text } = require('./serviceError');
const { isSupportStaff } = require('./supportStaff');

const TYPES = { suggestion: 'Suggestion', complaint: 'Complaint', compliment: 'Compliment' };
const CATEGORIES = { general: 'General', equipment: 'Equipment', booking: 'Booking System', staff: 'Staff', training: 'Training', facilities: 'Facilities' };
const STATUSES = { submitted: 'Submitted', under_review: 'Under review', planned: 'Planned', acknowledged: 'Acknowledged', resolved: 'Resolved' };

const CREATE_TABLE = `
    CREATE TABLE IF NOT EXISTS core_feedback (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id BIGINT NULL,
        is_anonymous TINYINT(1) NOT NULL DEFAULT 0,
        type VARCHAR(20) NOT NULL DEFAULT 'suggestion',
        category VARCHAR(50) NOT NULL DEFAULT 'general',
        title VARCHAR(255) NOT NULL,
        description TEXT NOT NULL,
        rating TINYINT NOT NULL DEFAULT 5,
        status VARCHAR(20) NOT NULL DEFAULT 'submitted',
        response TEXT NULL,
        responded_by BIGINT NULL,
        responded_at TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_feedback_user (user_id),
        KEY idx_feedback_status (status),
        CONSTRAINT fk_feedback_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE SET NULL,
        CONSTRAINT fk_feedback_responder FOREIGN KEY (responded_by) REFERENCES setup_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

async function ensureFeedbackSchema(db) {
    await db.query(CREATE_TABLE);
}

const oneOf = (value, allowed, label, fallback) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (!Object.prototype.hasOwnProperty.call(allowed, value)) throw new ServiceError(400, `Unknown ${label}`);
    return value;
};

const fullName = (alias) => `NULLIF(TRIM(CONCAT(COALESCE(${alias}.first_name, ''), ' ', COALESCE(${alias}.last_name, ''))), '')`;

// sendMail(to, subject, text); link() is a line pointing at the Support page ('' when the address is not known).
function createFeedbackService({ db, sendMail, link = () => '', appName = 'the facility', logger = console }) {
    const SELECT = `SELECT f.*, ${fullName('u')} AS author_name, ${fullName('r')} AS responded_by_name
        FROM core_feedback f LEFT JOIN setup_users u ON u.id = f.user_id LEFT JOIN setup_users r ON r.id = f.responded_by`;
    const shown = (row) => ({ ...row, is_anonymous: !!row.is_anonymous });
    const find = async (id) => {
        const row = (await db.query(`${SELECT} WHERE f.id = ?`, [Number(id) || 0]))[0];
        return row ? shown(row) : null;
    };

    // Staff see everything; everyone else what they sent under their own name.
    async function list(user) {
        const rows = isSupportStaff(user)
            ? await db.query(`${SELECT} ORDER BY f.created_at DESC, f.id DESC`)
            : await db.query(`${SELECT} WHERE f.user_id = ? ORDER BY f.created_at DESC, f.id DESC`, [user.id]);
        return rows.map(shown);
    }

    // Who is told about new feedback: the people picked under Preferences for ticket notifications; if nobody is
    // picked, the administrators and facility managers.
    async function recipients(exceptUserId) {
        const prefs = await db.query("SELECT ticket_notification_user_ids AS ids FROM setup_user_preferences WHERE ticket_notification_user_ids IS NOT NULL AND ticket_notification_user_ids <> ''");
        const picked = [...new Set(prefs.flatMap((p) => String(p.ids).split(',')).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
        const people = picked.length
            ? await db.query(`SELECT id, email, first_name FROM setup_users WHERE id IN (${picked.map(() => '?').join(',')}) AND status = 'active'`, picked)
            : await db.query(`SELECT DISTINCT u.id, u.email, u.first_name FROM setup_users u
                JOIN setup_user_roles ur ON ur.user_id = u.id JOIN setup_roles r ON r.id = ur.role_id
                WHERE r.role IN ('administrator', 'facility_manager') AND u.status = 'active'`);
        return people.filter((p) => p.email && p.id !== exceptUserId);
    }

    async function send(person, subject, body) {
        try {
            await sendMail(person.email, subject, body);
        } catch (err) {
            logger.error(`feedback: an e-mail could not be sent: ${err.message}`);
        }
    }

    async function tellStaff(item, sender) {
        const who = item.is_anonymous ? 'Anonymous' : (item.author_name || sender.username);
        const subject = `New feedback (${TYPES[item.type]}): ${item.title}`;
        for (const person of await recipients(item.is_anonymous ? null : sender.id)) {
            await send(person, subject, `Hello ${person.first_name || ''},

New feedback was sent through ${appName}.

- Type: ${TYPES[item.type]}
- Category: ${CATEGORIES[item.category]}
- Rating: ${item.rating} of 5
- From: ${who}

${item.title}

${item.description}

Open Support, then Feedback, to answer it.
${link()}`);
        }
    }

    async function tellAuthor(item) {
        const author = (await db.query('SELECT id, email, first_name FROM setup_users WHERE id = ?', [item.user_id]))[0];
        if (!author || !author.email) return;
        await send(author, `Your feedback: ${item.title}`, `Hello ${author.first_name || ''},

The team has updated your feedback "${item.title}".

- Status: ${STATUSES[item.status]}
${item.response ? `\nResponse:\n${item.response}\n` : ''}
${link()}`);
    }

    // -> { item, mail: a promise for the e-mails, which the request does not wait for }
    async function create(body = {}, user) {
        const type = oneOf(body.type, TYPES, 'type', 'suggestion');
        const category = oneOf(body.category, CATEGORIES, 'category', 'general');
        const title = text(body.title, 'Title', 255, { required: true });
        const description = text(body.description, 'Description', 10000, { required: true });
        const rating = body.rating === undefined ? 5 : Number(body.rating);
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ServiceError(400, 'The rating is 1 to 5');
        const anonymous = body.anonymous === true;
        const r = await db.query(
            'INSERT INTO core_feedback (user_id, is_anonymous, type, category, title, description, rating) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [anonymous ? null : user.id, anonymous ? 1 : 0, type, category, title, description, rating]);
        const item = await find(r.insertId);
        const mail = tellStaff(item, user).catch((err) => logger.error(`feedback: the staff were not told: ${err.message}`));
        return { item, mail };
    }

    // staff: { status, response }; the author (when named) is told of a change
    async function answer(id, body = {}, user) {
        const before = await find(id);
        if (!before) throw new ServiceError(404, 'That feedback no longer exists');
        const status = oneOf(body.status, STATUSES, 'status', before.status);
        const response = body.response === undefined ? before.response : (text(body.response, 'Response', 10000) || null);
        const answered = response !== before.response;
        if (status === before.status && !answered) return { item: before, mail: Promise.resolve() };
        await db.query(
            `UPDATE core_feedback SET status = ?, response = ?${answered ? ', responded_by = ?, responded_at = CURRENT_TIMESTAMP' : ''} WHERE id = ?`,
            [status, response, ...(answered ? [user.id] : []), before.id]);
        const item = await find(id);
        const mail = item.user_id && item.user_id !== user.id
            ? tellAuthor(item).catch((err) => logger.error(`feedback: the author was not told: ${err.message}`))
            : Promise.resolve();
        return { item, mail };
    }

    async function remove(id) {
        const r = await db.query('DELETE FROM core_feedback WHERE id = ?', [Number(id) || 0]);
        if (!r.affectedRows) throw new ServiceError(404, 'That feedback no longer exists');
    }

    return { list, create, answer, remove, recipients };
}

module.exports = { TYPES, CATEGORIES, STATUSES, CREATE_TABLE, ensureFeedbackSchema, createFeedbackService };
