const { createScreensService, normalizeNucleoScreens, collectQuick, isOffered, readFilePath, ScreenError } = require('../src/core/services/screensService');

const BINDINGS = {
    format: 1, roots: ['wellimages'],
    reads: { plates: { quick: 'plates.list', args: {} }, wells: { quick: 'plate.wells', args: { plate_id: '$plate' }, when: '$plate != null' } },
    widgets: {
        score3: { on: { clicked: [{ quick: 'score.add', args: { well_drop_id: '$drop', level: 3 } }, { refresh: 'records' }] } },
        table: { context: [{ text: 'Open', steps: [{ quick: 'plate.open', args: { id: '$row.id' }, project: '$p' }] }] }
    },
    actions: { actionRefresh: { on: { triggered: [{ refresh: '*' }] } } }
};
const DESCRIPTION = { format: 1, app: 'crystaleye', screen: 'main', program: { name: 'crystaleye', version: '1.0.48' }, root: { name: 'centralwidget', class: 'QWidget' } };

function setup({ pageAllowed = true, moduleAllowed = true, bindings = BINDINGS, calls = [] } = {}) {
    const nucleo = {
        internals: {
            config: () => ({ url: 'http://nucleo', token: 'secret' }),
            submitterName: async (id) => `user${id}`,
            appPath: (app) => `/apps/${app}`,
            quickTimeoutMs: 1000,
            roleHeaders: (roles) => ({ 'X-Nucleo-Roles': (roles || []).join(',') }),
            call: async (cfg, behalf, method, path, body, options = {}) => {
                calls.push({ behalf, method, path, body, screen: options.screen || null, headers: options.headers || null });
                if (path.includes('/screens/')) return { description: DESCRIPTION, bindings, hash: 'h1' };
                if (path.includes('/quick/plates.list')) return { ok: true, result: { plates: [{ id: 1, barcode: 'P1' }] } };
                if (path.includes('/quick/score.add')) return { ok: false, message: 'already scored', errors: { score3: 'already' } };
                if (path.includes('/files/')) return { bytes: Buffer.from('JPEG'), type: 'image/jpeg' };
                if (path.includes('/events')) { const e = new Error('no'); e.reason = 'not_found'; throw e; }
                return {};
            }
        }
    };
    let t = 0;
    const service = createScreensService({
        nucleo, canAccess: async () => moduleAllowed, canAccessPage: async () => pageAllowed, logger: { warn() {} }, now: () => t
    });
    service.declare('crystaleye', normalizeNucleoScreens([{ app: 'crystaleye', screens: ['main', 'setup'], page: 'screens' }], 'crystaleye'));
    return { service, calls, advance: (ms) => { t += ms; } };
}
const user = { id: 7, roles: ['facility_user'] };

describe('manifest nucleoScreens', () => {
    test('keeps a valid entry and drops the rest', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(normalizeNucleoScreens([{ app: 'a', screens: ['main'], page: 'p' }, { app: 'bad app', screens: ['x'] }, { app: 'b', screens: [] }, { app: 'a', screens: ['dup'] }], 'm'))
            .toEqual([{ app: 'a', screens: ['main'], page: 'p' }]);
        expect(normalizeNucleoScreens('x', 'm')).toEqual([]);
        expect(normalizeNucleoScreens(undefined, 'm')).toEqual([]);
        warn.mockRestore();
    });
});

describe('the bindings are the allow-list', () => {
    test('every quick request is found wherever it stands', () => {
        expect(collectQuick(BINDINGS).map((q) => q.name).sort()).toEqual(['plate.open', 'plate.wells', 'plates.list', 'score.add']);
    });
    test('the name and the argument names must match, a project only where the binding has one', () => {
        expect(isOffered(BINDINGS, 'plates.list', {}, null)).toBe(true);
        expect(isOffered(BINDINGS, 'plate.wells', { plate_id: 3 }, null)).toBe(true);
        expect(isOffered(BINDINGS, 'plate.wells', { plate_id: 3, extra: 1 }, null)).toBe(false);
        expect(isOffered(BINDINGS, 'plate.wells', {}, null)).toBe(false);
        expect(isOffered(BINDINGS, 'plates.delete', {}, null)).toBe(false);
        expect(isOffered(BINDINGS, 'plates.list', {}, 'p1')).toBe(false);
        expect(isOffered(BINDINGS, 'plate.open', { id: 1 }, 'p1')).toBe(true);
    });
});

describe('file paths', () => {
    test.each([['a/b.jpg', ['a', 'b.jpg']], ['x.png', ['x.png']]])('accepts %s', (p, parts) => expect(readFilePath(p)).toEqual(parts));
    test.each(['../etc/passwd', 'a/../b', '/abs', 'a//b', 'a\\b', 'a/./b', '', 'a\0b', 5, null])('refuses %p', (p) => expect(readFilePath(p)).toBeNull());
});

describe('screens service', () => {
    test('serves the screen to a user with the page, in their name, naming the screen', async () => {
        const { service, calls } = setup();
        const data = await service.getScreen(user, 'crystaleye', 'crystaleye', 'main');
        expect(data.description.screen).toBe('main');
        expect(data.hash).toBe('h1');
        expect(data.formats).toEqual({ min: 1, max: 1 });
        expect(data.notice).toBeNull();
        expect(calls[0]).toMatchObject({ behalf: 'user7', screen: 'crystaleye/main' });
    });

    test('refuses an unlisted screen or module with 404, and a missing page with 403 before Nucleo is asked', async () => {
        let s = setup();
        await expect(s.service.getScreen(user, 'crystaleye', 'crystaleye', 'nope')).rejects.toMatchObject({ status: 404 });
        await expect(s.service.getScreen(user, 'other', 'crystaleye', 'main')).rejects.toMatchObject({ status: 404 });
        s = setup({ moduleAllowed: false });
        await expect(s.service.getScreen(user, 'crystaleye', 'crystaleye', 'main')).rejects.toMatchObject({ status: 404 });
        s = setup({ pageAllowed: false });
        await expect(s.service.getScreen(user, 'crystaleye', 'crystaleye', 'main')).rejects.toMatchObject({ status: 403, reason: 'no_page_access' });
        expect(s.calls).toHaveLength(0);
    });

    test('a format outside the range comes with a notice, and no request is passed on', async () => {
        const { service } = setup({ bindings: { ...BINDINGS, format: 2 } });
        const data = await service.getScreen(user, 'crystaleye', 'crystaleye', 'main');
        expect(data.notice).toMatchObject({ format: 2, min: 1, max: 1 });
        await expect(service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.list', {})).rejects.toMatchObject({ status: 409 });
    });

    test('asks a quick request the bindings offer, passing the program\'s answer on', async () => {
        const { service, calls } = setup();
        const answer = await service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.list', {});
        expect(answer).toEqual({ ok: true, result: { plates: [{ id: 1, barcode: 'P1' }] } });
        expect(calls.at(-1)).toMatchObject({ method: 'POST', path: '/apps/crystaleye/quick/plates.list', behalf: 'user7', screen: 'crystaleye/main' });
    });

    test('the asker\'s roles go with the request, taken from the session', async () => {
        const { service, calls } = setup();
        await service.quick({ id: 7, roles: ['developer', 'facility_manager'] }, 'crystaleye', 'crystaleye', 'main', 'plates.list', {});
        expect(calls.at(-1).headers).toEqual({ 'X-Nucleo-Roles': 'developer,facility_manager' });
    });

    test('an answer without "ok" is a program error, never guessed at', async () => {
        const { service } = setup();                       // the mock answers {} to plate.wells
        const answer = await service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plate.wells', { plate_id: 1 });
        expect(answer).toMatchObject({ ok: false, reason: 'bad_answer' });
        expect(answer.result).toBeUndefined();
    });

    test('passes a program answer with ok:false on as it is (a refusal is not an error)', async () => {
        const { service } = setup();
        const answer = await service.quick(user, 'crystaleye', 'crystaleye', 'main', 'score.add', { well_drop_id: 4, level: 3 });
        expect(answer).toEqual({ ok: false, message: 'already scored', errors: { score3: 'already' } });
    });

    test('refuses a request no binding offers, with Nucleo never asked for it', async () => {
        const { service, calls } = setup();
        await expect(service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.delete', {})).rejects.toMatchObject({ status: 403, reason: 'not_in_bindings' });
        await expect(service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plate.wells', { plate_id: 1, hack: 1 })).rejects.toMatchObject({ status: 403 });
        expect(calls.filter((c) => c.path.includes('/quick/'))).toHaveLength(0);
    });

    test('rejects a project name that is not one', async () => {
        const { service } = setup();
        await expect(service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plate.open', { id: 1 }, '../x')).rejects.toBeInstanceOf(ScreenError);
    });

    test('serves a file only from a root the bindings name, refusing traversal before Nucleo', async () => {
        const { service, calls } = setup();
        const got = await service.file(user, 'crystaleye', 'crystaleye', 'main', 'wellimages', 'P1/a.jpg', '512');
        expect(got.type).toBe('image/jpeg');
        expect(calls.at(-1).path).toBe('/apps/crystaleye/files/wellimages/P1/a.jpg?max=512');
        await expect(service.file(user, 'crystaleye', 'crystaleye', 'main', 'secrets', 'a.jpg')).rejects.toMatchObject({ status: 403 });
        await expect(service.file(user, 'crystaleye', 'crystaleye', 'main', 'wellimages', '../a.jpg')).rejects.toMatchObject({ status: 400 });
        await expect(service.file(user, 'crystaleye', 'crystaleye', 'main', 'wellimages', 'a.jpg', '99')).rejects.toMatchObject({ status: 400 });
    });

    test('an included screen is asked in the name of the window that includes it, which must be listed too', async () => {
        const { service, calls } = setup();
        await service.getScreen(user, 'crystaleye', 'crystaleye', 'setup', 'main');
        await service.quick(user, 'crystaleye', 'crystaleye', 'setup', 'plates.list', {}, undefined, 'main');
        await service.file(user, 'crystaleye', 'crystaleye', 'setup', 'wellimages', 'a.jpg', undefined, 'main');
        expect(calls.map((c) => c.screen)).toEqual(Array(calls.length).fill('crystaleye/main'));
        expect(calls[0].path).toBe('/apps/crystaleye/screens/setup');
        await expect(service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.list', {}, undefined, 'unlisted')).rejects.toMatchObject({ status: 404 });
        await expect(service.getScreen(user, 'crystaleye', 'crystaleye', 'unlisted', 'main')).rejects.toMatchObject({ status: 404 });
    });

    test('the screen is cached for a short time and fetched again after it', async () => {
        const { service, calls, advance } = setup();
        await service.getScreen(user, 'crystaleye', 'crystaleye', 'main');
        await service.getScreen(user, 'crystaleye', 'crystaleye', 'main');
        expect(calls.filter((c) => c.path.includes('/screens/'))).toHaveLength(1);
        advance(31000);
        await service.getScreen(user, 'crystaleye', 'crystaleye', 'main');
        expect(calls.filter((c) => c.path.includes('/screens/'))).toHaveLength(2);
    });

    test('an event stream Nucleo does not have is reported as unavailable', async () => {
        const { service } = setup();
        const seen = [];
        const stop = await service.subscribe(user, 'crystaleye', 'crystaleye', 'main', (m) => seen.push(m.type));
        await new Promise((r) => setTimeout(r, 20));
        expect(seen).toEqual(['unavailable']);
        stop();
    });
});

describe('timing for the Server-Timing header', () => {
    test('quick and file fill in the time spent on Nucleo, and on fetching the screen only when it was not known', async () => {
        const { service } = setup();
        const first = {};
        await service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.list', {}, undefined, undefined, first);
        expect(first.nucleoMs).toBeGreaterThanOrEqual(0);
        expect(first.screenMs).toBeGreaterThanOrEqual(0);
        const second = {};
        await service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.list', {}, undefined, undefined, second);
        expect(second.nucleoMs).toBeGreaterThanOrEqual(0);
        expect(second.screenMs).toBeUndefined();                      // the screen was already known
        const filed = {};
        await service.file(user, 'crystaleye', 'crystaleye', 'main', 'wellimages', 'a/b.jpg', undefined, undefined, filed);
        expect(filed.nucleoMs).toBeGreaterThanOrEqual(0);
    });
    test('without a timing object nothing changes', async () => {
        const { service } = setup();
        expect(await service.quick(user, 'crystaleye', 'crystaleye', 'main', 'plates.list', {})).toMatchObject({ ok: true });
    });
});
