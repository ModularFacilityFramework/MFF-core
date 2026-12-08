// Users & Groups -> Resources: the same grants the Setup screens edit, seen the other way round - what one person, group
// or role gets: modules (and their pages), storage and, for a person, sign-in to this app. Reading is here; module and
// page ticks are saved through moduleAccessService.applyGrants (PATCH /modules-management/grants), storage here.
// Storage of a group or role counts for every member (setup_storage_grants); a person's own is
// setup_users.workspace_storage_enabled (workspaceService.js asks both).
const { fixedRoles } = require('./fixedRoles');
const { highest } = require('./pageLevels');
const { mayOpenCorePage } = require('./corePages');

const KINDS = ['user', 'group', 'role'];

async function ensureStorageGrantSchema(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS setup_storage_grants (
        subject_type ENUM('group','role') NOT NULL,
        subject_id BIGINT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (subject_type, subject_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

class ResourceError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function createResourcesService({ pool, moduleAccess, getModules, getDeclaredPages, isPrivate, superuserRole = '' }) {
    const run = (sql, params) => pool.query(sql, params);
    const fixed = () => fixedRoles(superuserRole);
    const fullName = (u) => `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username;

    const modules = () => getModules().map((m) => ({
        id: m.id, label: m.label, private: !!isPrivate(m.id), accessLevels: !!m.accessLevels,
        pages: getDeclaredPages(m).map((p) => ({ key: p.key, label: p.label, admin: !!p.admin, openByDefault: !!p.openByDefault }))
    }));

    // Everything the three lists need, read once.
    async function context() {
        const [groups, roles, userRoles, moduleGrants, roleGrants, storage] = await Promise.all([
            run('SELECT id, group_name, archived_at FROM setup_groups ORDER BY group_name'),
            run('SELECT id, role FROM setup_roles ORDER BY role'),
            run('SELECT user_id, role_id FROM setup_user_roles'),
            run('SELECT module_id, subject_type, subject_id FROM setup_module_access'),
            run('SELECT module_id, role_id FROM setup_module_access_roles'),
            run('SELECT subject_type, subject_id FROM setup_storage_grants')
        ]);
        const roleName = new Map(roles.map((r) => [Number(r.id), r.role]));
        const rolesOf = new Map();
        for (const r of userRoles) {
            const list = rolesOf.get(Number(r.user_id)) || [];
            list.push({ id: Number(r.role_id), name: roleName.get(Number(r.role_id)) });
            rolesOf.set(Number(r.user_id), list);
        }
        const granted = new Set([
            ...moduleGrants.map((g) => `${g.module_id}|${g.subject_type}|${Number(g.subject_id)}`),
            ...roleGrants.map((g) => `${g.module_id}|role|${Number(g.role_id)}`)
        ]);
        return {
            groups, roles, rolesOf,
            groupName: new Map(groups.map((g) => [Number(g.id), g.group_name])),
            has: (moduleId, kind, id) => granted.has(`${moduleId}|${kind}|${Number(id)}`),
            stores: new Set(storage.map((s) => `${s.subject_type}|${Number(s.subject_id)}`))
        };
    }

    // { own, from: [what else gives it] } per module, for a subject that may also inherit from `parents`
    function ticks(ctx, kind, id, parents) {
        return Object.fromEntries(modules().filter((m) => !m.private).map((m) => [m.id, {
            own: ctx.has(m.id, kind, id),
            from: parents.filter((p) => ctx.has(m.id, p.kind, p.id)).map((p) => p.label)
        }]));
    }

    async function rows(list) {
        const ctx = await context();
        if (list === 'users') {
            const users = await run(`SELECT id, username, first_name, last_name, status, account_type, registration_pending, group_id,
                workspace_storage_enabled FROM setup_users ORDER BY first_name, last_name, username`);
            return users.map((u) => {
                const id = Number(u.id);
                const groupId = u.group_id === null ? null : Number(u.group_id);
                const held = ctx.rolesOf.get(id) || [];
                const parents = [
                    ...(groupId === null ? [] : [{ kind: 'group', id: groupId, label: `group ${ctx.groupName.get(groupId)}` }]),
                    ...held.map((r) => ({ kind: 'role', id: r.id, label: `role ${r.name}` }))
                ];
                const fixedBy = held.map((r) => r.name).filter((name) => fixed().includes(name));
                return {
                    kind: 'user', id, name: fullName(u), username: u.username,
                    group: groupId === null ? '' : ctx.groupName.get(groupId) || '', roles: held.map((r) => r.name),
                    active: u.status === 'active', fixedBy,
                    modules: ticks(ctx, 'user', id, parents),
                    storage: {
                        own: !!u.workspace_storage_enabled,
                        from: parents.filter((p) => ctx.stores.has(`${p.kind}|${p.id}`)).map((p) => p.label)
                    },
                    login: { enabled: u.account_type === 'standard', pending: !!u.registration_pending }
                };
            });
        }
        const members = new Map((await run(list === 'groups'
            ? "SELECT group_id AS id, COUNT(*) AS n FROM setup_users WHERE status = 'active' AND group_id IS NOT NULL GROUP BY group_id"
            : "SELECT ur.role_id AS id, COUNT(*) AS n FROM setup_user_roles ur JOIN setup_users u ON u.id = ur.user_id WHERE u.status = 'active' GROUP BY ur.role_id"
        )).map((r) => [Number(r.id), Number(r.n)]));
        const source = list === 'groups'
            ? ctx.groups.filter((g) => !g.archived_at).map((g) => ({ kind: 'group', id: Number(g.id), name: g.group_name }))
            : ctx.roles.map((r) => ({ kind: 'role', id: Number(r.id), name: r.role }));
        // the app's own pages are limited by role, so they appear on the role rows: open or not
        const appPages = list === 'roles'
            ? await run('SELECT page_name, allowed_roles, is_enabled FROM setup_page_access ORDER BY page_order, page_name')
            : [];
        return source.map((s) => ({
            ...s,
            ...(s.kind === 'role' ? { appPages: appPages.map((p) => ({ name: p.page_name, open: mayOpenCorePage(p, [s.name], fixed()) })) } : {}),
            members: members.get(s.id) || 0,
            fixedBy: s.kind === 'role' && fixed().includes(s.name) ? [s.name] : [],
            modules: ticks(ctx, s.kind, s.id, []),
            storage: { own: ctx.stores.has(`${s.kind}|${s.id}`), from: [] }
        }));
    }

    // Who a page question is about: { kind, id, groupId, groupName, roles: [{ id, name }] }
    async function subject(kind, id) {
        const ctx = await context();
        const missing = () => new ResourceError(404, `That ${kind} no longer exists.`);
        if (kind === 'user') {
            const [u] = await run('SELECT id, group_id FROM setup_users WHERE id = ?', [id]);
            if (!u) throw missing();
            const groupId = u.group_id === null ? null : Number(u.group_id);
            return { ctx, kind, id, groupId, groupName: ctx.groupName.get(groupId), roles: ctx.rolesOf.get(id) || [] };
        }
        const found = (kind === 'group' ? ctx.groups : ctx.roles).find((x) => Number(x.id) === id);
        if (!found) throw missing();
        return { ctx, kind, id, groupId: null, roles: kind === 'role' ? [{ id, name: found.role }] : [] };
    }

    // The pages of one module for one row: what is set on it (own), what it has now (level) and why (from).
    async function pages(kind, id, moduleId) {
        if (!KINDS.includes(kind)) throw new ResourceError(400, 'Unknown list');
        const mod = modules().find((m) => m.id === moduleId);
        if (!mod || mod.private) throw new ResourceError(404, `'${moduleId}' has no pages to set`);
        const who = await subject(kind, id);
        const isFixed = who.roles.some((r) => fixed().includes(r.name));
        const parents = [
            ...(who.groupId === null ? [] : [{ kind: 'group', id: who.groupId }]),
            ...(kind === 'user' ? who.roles.map((r) => ({ kind: 'role', id: r.id })) : [])
        ];
        const hasModule = isFixed || who.ctx.has(moduleId, kind, id) || parents.some((p) => who.ctx.has(moduleId, p.kind, p.id));
        const out = [];
        for (const page of mod.pages) {
            const rules = await moduleAccess.describePage(moduleId, page.key);
            const own = (kind === 'user' ? rules.users.get(id) : kind === 'group' ? rules.groups.get(id) : rules.roles.get(who.roles[0].name)) || null;
            let level = own || rules.everyoneElse;
            let from = own ? 'set here' : 'everyone with the module';
            if (isFixed) { level = 'write'; from = 'always'; } else if (kind === 'user') {
                const held = [
                    ...who.roles.filter((r) => rules.roles.has(r.name)).map((r) => ({ level: rules.roles.get(r.name), from: `role ${r.name}` })),
                    ...(who.groupId !== null && rules.groups.has(who.groupId) ? [{ level: rules.groups.get(who.groupId), from: `group ${who.groupName}` }] : [])
                ];
                if (!hasModule) { level = 'none'; from = 'no access to the module'; } else if (!own && held.length) {
                    level = highest(held.map((h) => h.level));
                    from = held.find((h) => h.level === level).from;
                }
            }
            out.push({ ...page, own, level, from });
        }
        return { moduleId, accessLevels: mod.accessLevels, hasModule, fixed: isFixed, pages: out };
    }

    async function setStorage(kind, id, enabled, by) {
        if (!KINDS.includes(kind) || !Number.isInteger(id) || typeof enabled !== 'boolean') {
            throw new ResourceError(400, 'kind, id and enabled are needed');
        }
        let before;
        if (kind === 'user') {
            const [u] = await run('SELECT workspace_storage_enabled FROM setup_users WHERE id = ?', [id]);
            if (!u) throw new ResourceError(404, 'That user no longer exists.');
            before = !!u.workspace_storage_enabled;
            if (before !== enabled) await run('UPDATE setup_users SET workspace_storage_enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
        } else {
            await subject(kind, id);
            before = (await run('SELECT 1 FROM setup_storage_grants WHERE subject_type = ? AND subject_id = ?', [kind, id])).length > 0;
            if (before !== enabled) {
                await run(enabled
                    ? 'INSERT IGNORE INTO setup_storage_grants (subject_type, subject_id) VALUES (?, ?)'
                    : 'DELETE FROM setup_storage_grants WHERE subject_type = ? AND subject_id = ?', [kind, id]);
            }
        }
        if (before === enabled) return false;
        await run(`INSERT INTO core_grant_changes (changed_by, changed_by_username, module_id, subject_type, subject_id, old_value, new_value)
            VALUES (?, ?, 'core:storage', ?, ?, ?, ?)`,
        [(by && by.id) || null, (by && by.username) || null, kind, id, before ? 'yes' : null, enabled ? 'yes' : null]);
        return true;
    }

    return { modules, rows, pages, setStorage };
}

module.exports = { ensureStorageGrantSchema, createResourcesService, ResourceError };
