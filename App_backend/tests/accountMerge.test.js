// Registering with the username / email of a no-login record, and "Approve & merge": one account at the end, the record's
// id and everything that refers to it kept, nothing lost, every merge logged, two login accounts never merged.
// Real SQL and the real routes. Run with scripts/isolated-db.sh (sets MFF_TEST_DB_SOCKET); skips otherwise, and connects
// through that socket only.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const speakeasy = require('speakeasy');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_merge_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true)
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('accountMerge.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('register against a no-login record, approve and merge (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, merge, email;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Passw0rdOK';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const one = async (sql, params = []) => (await pool.query(sql, params))[0];
    const byId = (id) => one('SELECT * FROM setup_users WHERE id = ?', [id]);
    const count = async (sql, params = []) => Number((await one(`SELECT COUNT(*) AS n FROM ${sql}`, params)).n);
    const login = (username, password = PW) => request(app).post(`${API}/auth/login`).send({ username, password });
    const register = (over = {}) => request(app).post(`${API}/auth/register-mail`).send({
        username: 'qrs123', password: PW, first_name: 'Nina', last_name: 'Smith', email: 'nina.smith@example.org', ...over
    });
    const get = (url, who = 'adm') => request(app).get(`${API}${url}`).set(as(who));
    const post = (url, body = {}, who = 'adm') => request(app).post(`${API}${url}`).set(as(who)).send(body);
    const put = (url, body, who = 'adm') => request(app).put(`${API}${url}`).set(as(who)).send(body);
    const preview = (source, target, choices, who) => post(`/users/${source}/merge-preview`, { target_id: target, choices }, who);
    const approve = async (source, target, choices, who) => {
        const p = await preview(source, target, choices, who);
        expect(p.body.plan.blockers).toEqual([]);
        return post(`/users/${source}/merge`, { target_id: target, choices, fingerprint: p.body.plan.fingerprint }, who);
    };
    const pendingRow = () => one('SELECT * FROM setup_users WHERE registration_pending = 1');

    async function addUser(username, { status = 'active', type = 'standard', pending = 0, role, first, last, mail, extra = {} } = {}) {
        const columns = { username, password_hash: type === 'no_login' ? '!no_login' : await bcrypt.hash(PW, 4),
            first_name: first || username, last_name: last || 'T', email: mail || `${username}@example.org`,
            status, account_type: type, registration_pending: pending, totp_enabled: type === 'standard' ? 1 : 0, ...extra };
        const r = await pool.query(`INSERT INTO setup_users (${Object.keys(columns).join(', ')}) VALUES (${Object.keys(columns).map(() => '?').join(', ')})`, Object.values(columns));
        ids[username] = r.insertId;
        if (role) await addRole(r.insertId, role);
        return r.insertId;
    }
    const addRole = (id, role) => pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [id, role]);
    const rolesOf = async (id) => (await pool.query('SELECT r.role FROM setup_user_roles u JOIN setup_roles r ON r.id = u.role_id WHERE u.user_id = ? ORDER BY r.role', [id])).map((x) => x.role);

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        merge = require('../src/core/services/accountMergeService');
        email = require('../src/core/services/emailService');
        app = require('../src/core/index');
        request = require('supertest');
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });
    beforeEach(async () => {
        for (const t of ['core_user_merge_log', 'setup_module_access', 'setup_module_page_access', 'setup_user_preferences', 'core_app_branding',
            'core_module_background_audit', 'setup_users', 'setup_groups']) await pool.query(`DELETE FROM ${t}`);
        require('../src/core/services/cache').del('users:all:default');
        email.sendEmail.mockClear();
        email.sendLocalMail.mockClear();
        await addUser('adm', { role: 'administrator' });
    });

    // The no-login record that is the real person: group, job position, PI of a group, module grants.
    async function theRecord(over = {}) {
        const group = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Smith lab')")).insertId;
        const job = (await one("SELECT id FROM setup_job_positions WHERE name = 'PI'")).id;
        const id = await addUser('qrs123', { type: 'no_login', role: 'facility_user', first: 'Nina', last: 'Smith',
            mail: 'nina.smith@example.org', extra: { group_id: group, job_position_id: job, notes: 'imported' }, ...over });
        await pool.query('INSERT INTO setup_group_pis (group_id, user_id, is_primary) VALUES (?, ?, 1)', [group, id]);
        await pool.query("INSERT INTO setup_module_access (module_id, subject_type, subject_id) VALUES ('science', 'user', ?)", [id]);
        return { id, group, job };
    }

    describe('registration', () => {
        test('the username (and email) of a no-login record is accepted as a pending registration linked to it', async () => {
            const rec = await theRecord();
            const before = await byId(rec.id);
            const r = await register({ phone_number: '0123' });
            expect(r.body).toMatchObject({ success: true });
            expect(r.body.mfaSetupToken).toBeTruthy();
            const row = await pendingRow();
            expect(row.username).toMatch(/^~reg-/);
            expect(row.email).toMatch(/@pending\.invalid$/);
            expect([row.status, row.account_type]).toEqual(['inactive', 'standard']);
            expect(await one('SELECT * FROM setup_registration_claims')).toMatchObject(
                { user_id: row.id, target_user_id: rec.id, requested_username: 'qrs123', requested_email: 'nina.smith@example.org' });
            expect(await byId(rec.id)).toEqual(before);                       // nothing about the record changed
            expect(await count("setup_users WHERE username = 'qrs123'")).toBe(1);
            const mails = email.sendLocalMail.mock.calls.map((c) => c.join('\n')).join('\n');
            expect(mails).toMatch(new RegExp(`matches the existing no-login record #${rec.id} \\(qrs123\\)`));
            expect(mails).not.toMatch(/~reg-/);
        });

        test('a login account\'s username or email stays refused, and nothing is stored', async () => {
            await addUser('taken');
            expect((await register({ username: 'taken' })).body).toEqual({ success: false, message: 'Username already exists' });
            const r = await register({ username: 'fresh', email: 'taken@example.org' });
            expect([r.statusCode, r.body.message]).toEqual([400, 'An account with this email already exists']);
            await theRecord();
            expect((await register({ email: 'taken@example.org' })).statusCode).toBe(400);   // record's name, a login's email
            expect(await count('setup_users WHERE registration_pending = 1')).toBe(0);
        });

        test('only one waiting registration per username or email; "~" names are refused', async () => {
            await theRecord();
            expect((await register()).statusCode).toBe(200);
            const again = await register({ email: 'other@example.org' });
            expect([again.statusCode, again.body.message]).toEqual([400, merge.ALREADY_WAITING]);
            expect((await register({ username: 'different' })).statusCode).toBe(400);        // same email
            expect((await register({ username: '~reg-x', email: 'x@example.org' })).statusCode).toBe(400);
            expect(await count('setup_users WHERE registration_pending = 1')).toBe(1);
        });

        test('two registrations at the same moment: one is stored, the other refused cleanly', async () => {
            await theRecord();
            const both = await Promise.all([register(), register()]);
            expect(both.map((r) => r.statusCode).sort()).toEqual([200, 400]);
            expect(await count('setup_users WHERE registration_pending = 1')).toBe(1);
        });

        test('only the email matches a record: the real username is kept and the registration is linked', async () => {
            const rec = await theRecord();
            expect((await register({ username: 'ninas' })).statusCode).toBe(200);
            expect((await pendingRow()).username).toBe('ninas');
            expect((await one('SELECT target_user_id FROM setup_registration_claims')).target_user_id).toBe(rec.id);
        });

        test('a registration that matches nothing is stored as before, and a failing mail does not report failure', async () => {
            email.sendLocalMail.mockRejectedValueOnce(new Error('no mail server'));
            const r = await register({ username: 'brandnew', email: 'new@example.org' });
            expect(r.body.success).toBe(true);
            expect((await pendingRow()).username).toBe('brandnew');
            expect(await count('setup_registration_claims')).toBe(0);
            expect(await rolesOf((await pendingRow()).id)).toEqual(['facility_user']);
        });

        test('before approval, logging in answers "not active"; other no-login records answer as before', async () => {
            await theRecord();
            await addUser('contact', { type: 'no_login' });
            await register();
            expect((await login('qrs123')).body.message).toMatch(/not active/);
            expect((await login('contact')).body.message).toMatch(/cannot be used to log in/);
        });
    });

    describe('every other way of activating a matched registration', () => {
        test('approve, activate, status and the edit form are refused with mergeRequired and change nothing', async () => {
            const rec = await theRecord();
            await register();
            const row = await pendingRow();
            for (const r of [
                await post(`/users/${row.id}/approve`),
                await post(`/users/${row.id}/activate`),
                await put(`/users/${row.id}/status`, { status: 'active' }),
                await put(`/users/${row.id}`, { status: 'active' }),
                await put(`/users/${row.id}`, { account_type: 'no_login' })
            ]) {
                expect(r.statusCode).toBe(409);
                expect(r.body.mergeRequired).toBe(true);
            }
            expect(await byId(row.id)).toEqual(row);
            expect((await byId(rec.id)).account_type).toBe('no_login');
        });

        test('if the record is deleted, plain approval gives the registration its username and email', async () => {
            const rec = await theRecord();
            await register();
            const row = await pendingRow();
            await pool.query('DELETE FROM setup_users WHERE id = ?', [rec.id]);
            expect((await post(`/users/${row.id}/approve`)).statusCode).toBe(200);
            expect(await byId(row.id)).toMatchObject({ username: 'qrs123', email: 'nina.smith@example.org', status: 'active', registration_pending: 0 });
            expect(await count('setup_registration_claims')).toBe(0);
        });

        test('reject removes only the request, leaves the record, is logged, and the person can register again', async () => {
            const rec = await theRecord();
            const before = await byId(rec.id);
            await register();
            const row = await pendingRow();
            const r = await post(`/users/${row.id}/reject`);
            expect(r.body).toMatchObject({ success: true, removed: true });
            expect(await byId(row.id)).toBeUndefined();
            expect(await byId(rec.id)).toEqual(before);
            expect(email.sendEmail.mock.calls[0][0].to).toBe('nina.smith@example.org');
            const entry = await one('SELECT * FROM core_user_merge_log');
            expect(entry).toMatchObject({ action: 'reject', performed_by: ids.adm, performed_by_username: 'adm', source_user_id: row.id, source_username: 'qrs123' });
            expect(entry.details).not.toMatch(/\$2[aby]\$/);
            expect((await register()).statusCode).toBe(200);
        });
    });

    describe('approve & merge', () => {
        test('register, set up two-factor, approve: one account with the record\'s id that can log in, everything kept', async () => {
            const rec = await theRecord();
            const reg = await register({ phone_number: '0123' });
            // two-factor during registration: the authenticator shows the real username, not the placeholder
            const init = await request(app).post(`${API}/auth/mfa/setup/register-init`).send({ mfa_setup_token: reg.body.mfaSetupToken });
            expect(decodeURIComponent(init.body.otpauth)).toMatch(/qrs123/);
            expect(decodeURIComponent(init.body.otpauth)).not.toMatch(/~reg-/);
            const code = () => speakeasy.totp({ secret: init.body.secret, encoding: 'base32' });
            const confirm = await request(app).post(`${API}/auth/mfa/setup/register-confirm`).send({ mfa_setup_token: reg.body.mfaSetupToken, code: code() });
            expect(confirm.body.success).toBe(true);
            const row = await pendingRow();

            const listed = (await get('/users')).body.users.find((u) => u.id === row.id);
            expect(listed).toMatchObject({ requested_username: 'qrs123', requested_email: 'nina.smith@example.org', merge_target_id: rec.id, merge_target_username: 'qrs123' });
            const candidates = (await get(`/users/${row.id}/merge-candidates`)).body;
            expect(candidates).toMatchObject({ problem: null, linked_target_id: rec.id, source: { username: 'qrs123' } });
            expect(candidates.suggestions[0]).toMatchObject({ id: rec.id });

            const plan = (await preview(row.id, rec.id)).body.plan;
            expect(plan.blockers).toEqual([]);
            expect(plan).toMatchObject({ result_username: 'qrs123', result_email: 'nina.smith@example.org', result_roles: ['facility_user'] });
            expect(plan.kept.map((k) => k.label)).toEqual(expect.arrayContaining(['Groups they are PI of', 'Module access grants']));
            expect(plan.fields.find((f) => f.field === 'phone_number')).toMatchObject({ record: '', registration: '0123', result: '0123', from: 'registration' });
            expect(await byId(rec.id)).toMatchObject({ account_type: 'no_login', phone_number: null });   // a preview changes nothing

            const done = await post(`/users/${row.id}/merge`, { target_id: rec.id, fingerprint: plan.fingerprint });
            expect(done.body).toMatchObject({ success: true, id: rec.id, username: 'qrs123', emailed: true });
            expect(await byId(rec.id)).toMatchObject({ username: 'qrs123', email: 'nina.smith@example.org', account_type: 'standard', status: 'active',
                registration_pending: 0, group_id: rec.group, job_position_id: rec.job, notes: 'imported', phone_number: '0123', totp_enabled: 1 });
            expect(await byId(row.id)).toBeUndefined();
            expect(await count('setup_users WHERE last_name = ?', ['Smith'])).toBe(1);
            expect(await count('setup_registration_claims')).toBe(0);
            expect(await one('SELECT * FROM setup_group_pis WHERE user_id = ?', [rec.id])).toMatchObject({ group_id: rec.group, is_primary: 1 });
            expect(await count("setup_module_access WHERE subject_type = 'user' AND subject_id = ?", [rec.id])).toBe(1);
            expect(await count('setup_mfa_recovery_codes WHERE user_id = ?', [rec.id])).toBe(10);
            expect(await rolesOf(rec.id)).toEqual(['facility_user']);

            // log in with the registered password and the authenticator set up during registration
            const step1 = await login('qrs123');
            expect(step1.body.mfa_required).toBe(true);
            const step2 = await request(app).post(`${API}/auth/mfa/verify-totp`).send({ mfa_session_token: step1.body.mfa_session_token, code: code() });
            expect(step2.body.accessToken).toBeTruthy();

            const entry = await one('SELECT * FROM core_user_merge_log');
            expect(entry).toMatchObject({ action: 'merge', performed_by: ids.adm, performed_by_username: 'adm',
                source_user_id: row.id, source_username: 'qrs123', target_user_id: rec.id, target_username: 'qrs123' });
            expect(entry.created_at).toBeTruthy();
            const details = JSON.parse(entry.details);
            expect(details.record_before).toMatchObject({ id: rec.id, account_type: 'no_login' });
            expect(details.registration.id).toBe(row.id);
            expect(entry.details).not.toMatch(/password_hash|totp_secret|\$2[aby]\$/);
            expect((await get('/users/merge-log')).body.entries).toHaveLength(1);
            expect(email.sendEmail.mock.calls.map((c) => c[0].to)).toEqual(['nina.smith@example.org']);
        });

        test('an already-created duplicate (qrs123_1) ends as the one account qrs123, with both sets of references', async () => {
            const rec = await theRecord();
            const dup = await addUser('qrs123_1', { status: 'inactive', pending: 1, role: 'facility_user', first: 'Nina', last: 'Smith', mail: 'n.smith@uni.example', extra: { totp_enabled: 0 } });
            await addRole(dup, 'facility_staff');
            const other = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Core lab')")).insertId;
            await pool.query('INSERT INTO setup_group_pis (group_id, user_id, is_primary) VALUES (?, ?, 0), (?, ?, 1), (?, ?, 1)',
                [other, rec.id, rec.group, dup, other, dup]);
            // rec.group: both are PI, the duplicate is also flagged primary there
            await pool.query("INSERT INTO setup_module_access (module_id, subject_type, subject_id) VALUES ('science', 'user', ?), ('finance', 'user', ?), ('finance', 'group', ?)", [dup, dup, dup]);
            await pool.query("INSERT INTO setup_module_page_access (module_id, page_key, subject_type, subject_id) VALUES ('finance', 'usage', 'user', ?)", [dup]);
            const file = (await pool.query("INSERT INTO core_file_uploads (file_name, original_name, file_path, file_type, file_size, uploaded_by) VALUES ('a', 'a', 'a', 't', 1, ?)", [dup])).insertId;
            const ticket = (await pool.query("INSERT INTO core_tickets (user_id, title, description, assigned_to_id) VALUES (?, 't', 'd', ?)", [dup, dup])).insertId;
            await pool.query("INSERT INTO core_ticket_responses (ticket_id, user_id, response) VALUES (?, ?, 'r')", [ticket, dup]);
            await pool.query("INSERT INTO core_notifications (user_id, type, payload_json) VALUES (?, 'x', '{}')", [dup]);
            await pool.query("INSERT INTO core_comments (entity_type, entity_id, user_id, body) VALUES ('ticket', ?, ?, 'c')", [ticket, dup]);
            await pool.query("INSERT INTO core_shares (entity_type, entity_id, owner_id, target_user_id) VALUES ('file', ?, ?, ?), ('file', ?, ?, ?)", [file, dup, ids.adm, file, ids.adm, dup]);
            await pool.query("INSERT INTO core_page_state (user_id, state_key, state_value) VALUES (?, 'k', '\"record\"'), (?, 'k', '\"dup\"'), (?, 'only.dup', '1')", [rec.id, dup, dup]);
            await pool.query('INSERT INTO setup_user_preferences (user_id, user_management_user_ids, ticket_notification_user_ids) VALUES (?, ?, ?)',
                [ids.adm, `${dup},${ids.adm}`, `${rec.id},${dup}`]);
            await pool.query("INSERT INTO core_refresh_tokens (user_id, token, expires_at) VALUES (?, 'old', NOW())", [dup]);
            await pool.query("INSERT INTO core_app_branding (slot, updated_by) VALUES ('favicon', ?)", [dup]);

            const candidates = (await get(`/users/${dup}/merge-candidates`)).body;
            expect(candidates.linked_target_id).toBeNull();
            expect(candidates.suggestions[0].id).toBe(rec.id);
            expect(candidates.suggestions[0].reasons.join('; ')).toMatch(/looks like a copy of qrs123.*same first and last name/);

            const plan = (await preview(dup, rec.id)).body.plan;
            expect(plan.result_username).toBe('qrs123');
            expect(plan.fields.find((f) => f.field === 'username')).toMatchObject({ record: 'qrs123', registration: 'qrs123_1', choice: true, from: 'record' });
            expect(plan.warnings.join(' ')).toMatch(/email addresses differ/);
            expect(plan.warnings.join(' ')).toMatch(/facility_staff/);

            const r = await approve(dup, rec.id, { email: 'registration' });
            expect(r.body).toMatchObject({ success: true, id: rec.id, username: 'qrs123' });
            expect(await byId(rec.id)).toMatchObject({ username: 'qrs123', email: 'n.smith@uni.example', account_type: 'standard', status: 'active', group_id: rec.group });
            expect(await byId(dup)).toBeUndefined();
            expect((await login('qrs123')).body.accessToken).toBeTruthy();
            expect(await rolesOf(rec.id)).toEqual(['facility_staff', 'facility_user']);
            for (const [sql, n] of [
                ['core_file_uploads WHERE uploaded_by = ?', 1], ['core_tickets WHERE user_id = ?', 1], ['core_tickets WHERE assigned_to_id = ?', 1],
                ['core_ticket_responses WHERE user_id = ?', 1], ['core_notifications WHERE user_id = ?', 1], ['core_comments WHERE user_id = ?', 1],
                ['core_shares WHERE owner_id = ?', 1], ['core_shares WHERE target_user_id = ?', 1], ['core_page_state WHERE user_id = ?', 2],
                ["setup_module_access WHERE subject_type = 'user' AND subject_id = ?", 2],
                ["setup_module_page_access WHERE subject_type = 'user' AND subject_id = ?", 1],
                ['setup_group_pis WHERE user_id = ?', 2], ['setup_group_pis WHERE is_primary = 1 AND user_id = ?', 2],
                ['core_app_branding WHERE updated_by = ?', 1]
            ]) expect([sql, await count(sql, [rec.id])]).toEqual([sql, n]);
            // a GROUP grant whose group id happens to equal the removed user id is not a user reference
            expect(await count("setup_module_access WHERE subject_type = 'group' AND subject_id = ?", [dup])).toBe(1);
            expect((await one("SELECT state_value FROM core_page_state WHERE user_id = ? AND state_key = 'k'", [rec.id])).state_value).toBe('"record"');
            expect(await one('SELECT user_management_user_ids AS a, ticket_notification_user_ids AS b FROM setup_user_preferences'))
                .toEqual({ a: `${rec.id},${ids.adm}`, b: `${rec.id}` });
            const details = JSON.parse((await one('SELECT details FROM core_user_merge_log')).details);
            expect(details.removed_rows.core_page_state).toEqual([expect.objectContaining({ state_key: 'k', state_value: '"dup"' })]);
            expect(details.removed_rows.setup_module_access).toHaveLength(1);
        });

        test('taking the registration\'s values is a per-field choice', async () => {
            const rec = await theRecord({ first: 'N.' });
            await register();
            const row = await pendingRow();
            await approve(row.id, rec.id, { first_name: 'registration' });
            expect((await byId(rec.id)).first_name).toBe('Nina');
        });

        test('an inactive record becomes active', async () => {
            const rec = await theRecord({ status: 'inactive' });
            await register();
            await approve((await pendingRow()).id, rec.id);
            expect((await byId(rec.id)).status).toBe('active');
        });

        test('two login accounts are never merged, whatever is sent', async () => {
            const real = await addUser('realone', { first: 'Nina', last: 'Smith' });
            await register({ username: 'realone_1' });
            const row = await pendingRow();
            const plan = (await preview(row.id, real)).body.plan;
            expect(plan.blockers[0]).toMatch(/Both are login accounts/);
            const r = await post(`/users/${row.id}/merge`, { target_id: real, fingerprint: plan.fingerprint });
            expect(r.statusCode).toBe(409);
            expect(await byId(row.id)).toBeDefined();
            expect(await count('core_user_merge_log')).toBe(0);
            // also two active accounts, and another waiting registration as the "record"
            const second = await addUser('second');
            expect((await preview(second, real)).body.plan.blockers[0]).toMatch(/Both are login accounts/);
            await register({ username: 'another', email: 'another@example.org' });
            const another = await one("SELECT id FROM setup_users WHERE username = 'another'");
            expect((await preview(row.id, another.id)).body.plan.blockers[0]).toMatch(/itself a registration/);
        });

        test('an account that has logged in, or is active, or is itself no-login, cannot be the one merged away', async () => {
            const rec = await theRecord();
            const used = await addUser('used', { status: 'inactive', extra: { last_login: new Date() } });
            expect((await preview(used, rec.id)).body.plan.blockers.join()).toMatch(/already been used to log in/);
            const live = await addUser('live');
            expect((await preview(live, rec.id)).body.plan.blockers.join()).toMatch(/active login account/);
            const contact = await addUser('contact', { type: 'no_login' });
            expect((await preview(contact, rec.id)).body.plan.blockers.join()).toMatch(/cannot log in/);
            expect((await preview(rec.id, rec.id)).statusCode).toBe(400);
            expect((await preview(999999, rec.id)).statusCode).toBe(404);
            await register();
            expect((await preview((await pendingRow()).id, rec.id, { password_hash: 'registration' })).statusCode).toBe(400);
        });

        test('only a developer can approve a login that would hold the developer role', async () => {
            const rec = await theRecord();
            await addRole(rec.id, 'developer');
            await register();
            const row = await pendingRow();
            expect((await preview(row.id, rec.id)).body.plan.blockers.join()).toMatch(/developer role/);
            await addUser('dev', { role: 'developer' });
            expect((await preview(row.id, rec.id, {}, 'dev')).body.plan.blockers).toEqual([]);
        });

        test('merge endpoints and the log are for administrators and developers only', async () => {
            const rec = await theRecord();
            await register();
            const row = await pendingRow();
            await addUser('plainuser', { role: 'facility_user' });
            await addUser('manager', { role: 'facility_manager' });
            for (const who of ['plainuser', 'manager']) {
                expect((await get(`/users/${row.id}/merge-candidates`, who)).statusCode).toBe(403);
                expect((await preview(row.id, rec.id, {}, who)).statusCode).toBe(403);
                expect((await post(`/users/${row.id}/merge`, { target_id: rec.id }, who)).statusCode).toBe(403);
                expect((await get('/users/merge-log', who)).statusCode).toBe(403);
            }
            expect((await request(app).get(`${API}/users/merge-log`)).statusCode).toBe(401);
        });

        test('nothing happens without a preview, or when something changed since it', async () => {
            const rec = await theRecord();
            await register();
            const row = await pendingRow();
            expect((await post(`/users/${row.id}/merge`, { target_id: rec.id })).body.stale).toBe(true);
            const { fingerprint } = (await preview(row.id, rec.id)).body.plan;
            await pool.query("UPDATE setup_users SET room = '1.01' WHERE id = ?", [rec.id]);
            const r = await post(`/users/${row.id}/merge`, { target_id: rec.id, fingerprint });
            expect([r.statusCode, r.body.stale]).toEqual([409, true]);
            // different choices from the previewed ones are also "not what you saw"
            const fresh = (await preview(row.id, rec.id)).body.plan.fingerprint;
            await pool.query("UPDATE setup_users SET first_name = 'N.' WHERE id = ?", [rec.id]);
            expect((await post(`/users/${row.id}/merge`, { target_id: rec.id, fingerprint: fresh, choices: { first_name: 'registration' } })).statusCode).toBe(409);
            expect((await byId(rec.id)).account_type).toBe('no_login');
        });

        test('a table core does not know about that points to the removed account blocks the merge', async () => {
            const rec = await theRecord();
            await register();
            const row = await pendingRow();
            await pool.query('CREATE TABLE legacy_notes (id BIGINT AUTO_INCREMENT PRIMARY KEY, who BIGINT, FOREIGN KEY (who) REFERENCES setup_users(id) ON DELETE CASCADE)');
            try {
                expect((await preview(row.id, rec.id)).body.plan.blockers).toEqual([]);   // empty table: no harm
                await pool.query('INSERT INTO legacy_notes (who) VALUES (?)', [row.id]);
                const plan = (await preview(row.id, rec.id)).body.plan;
                expect(plan.blockers.join()).toMatch(/legacy_notes\.who holds 1 row/);
                expect((await post(`/users/${row.id}/merge`, { target_id: rec.id, fingerprint: plan.fingerprint })).statusCode).toBe(409);
                expect(await count('legacy_notes')).toBe(1);
            } finally {
                await pool.query('DROP TABLE legacy_notes');
            }
        });

        test('every foreign key to setup_users in schema.sql has a rule', async () => {
            const keys = await pool.query(`SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE
                WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'setup_users'`);
            expect(keys.length).toBeGreaterThan(10);
            expect(keys.filter((k) => !merge.REFERENCES.some((r) => r.table === k.t && r.column === k.c))).toEqual([]);
            // ... and every rule names a column that exists
            for (const r of merge.REFERENCES) {
                expect([r.table, r.column, await count('information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [r.table, r.column])])
                    .toEqual([r.table, r.column, 1]);
            }
        });

        test('a failure part-way (here: the log cannot be written) changes nothing at all', async () => {
            const rec = await theRecord();
            await register();
            const row = await pendingRow();
            await pool.query("INSERT INTO core_notifications (user_id, type, payload_json) VALUES (?, 'x', '{}')", [row.id]);
            const { fingerprint } = (await preview(row.id, rec.id)).body.plan;
            const before = [await byId(rec.id), await byId(row.id)];
            await pool.query("CREATE TRIGGER no_log BEFORE INSERT ON core_user_merge_log FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'log down'");
            try {
                const r = await post(`/users/${row.id}/merge`, { target_id: rec.id, fingerprint });
                expect(r.statusCode).toBe(500);
                expect(r.body.message).toMatch(/Nothing was changed/);
                expect(JSON.stringify(r.body)).not.toMatch(/log down/);
            } finally {
                await pool.query('DROP TRIGGER no_log');
            }
            expect([await byId(rec.id), await byId(row.id)]).toEqual(before);
            expect(await count('core_notifications WHERE user_id = ?', [row.id])).toBe(1);
            expect(await count('setup_registration_claims')).toBe(1);
        });

        test('an existing deployment gets the two tables at startup', async () => {
            await pool.query('DROP TABLE setup_registration_claims; DROP TABLE core_user_merge_log');
            await merge.ensureRegistrationSchema(pool);
            await merge.ensureRegistrationSchema(pool);
            await theRecord();
            expect((await register()).statusCode).toBe(200);
        });
    });

    test('match suggestions', () => {
        const record = { id: 5, username: 'qrs123', email: 'nina.smith@example.org', first_name: 'Nína', last_name: 'Smith' };
        const score = (r) => merge.matchScore(r, record).score;
        expect(score({ username: 'qrs123_1', first_name: 'x', last_name: 'y', email: 'z@z.org' })).toBeGreaterThanOrEqual(30);
        expect(score({ username: 'abc', first_name: 'Nina', last_name: 'SMITH', email: 'z@z.org' })).toBeGreaterThanOrEqual(30);   // accents, case
        expect(score({ username: 'abc', first_name: 'Smith', last_name: 'Nina', email: 'z@z.org' })).toBeGreaterThanOrEqual(30);
        expect(score({ username: 'abc', first_name: 'x', last_name: 'y', email: 'NINA.SMITH@example.org' })).toBeGreaterThanOrEqual(30);
        expect(score({ username: 'qrs999', first_name: 'Bob', last_name: 'Jones', email: 'bob@example.org' })).toBe(0);
    });
});
