// GET /api/modules failing (timeout, backend restarting after a module Install/Update) must never read as "no modules
// installed": last good list kept, no list at all = rejection, background retry with backoff, recovery announced.
let api;
let mod;
const ok = (data) => Promise.resolve({ data });
const down = () => Promise.reject(new Error('Network Error'));

beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.doMock('../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));
    api = require('../api/client').default;
    mod = require('./modules');
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

// This Jest has no advanceTimersByTimeAsync: advance, then let the promise chain settle.
const advance = async (ms) => { jest.advanceTimersByTime(ms); for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('a real answer, including an empty list, is cached and says reachable', async () => {
    api.get.mockReturnValueOnce(ok([]));
    expect(await mod.getModules()).toEqual([]);
    expect(mod.getModulesStatus().unreachable).toBe(false);
    expect(await mod.getModules()).toEqual([]);          // cached
    expect(api.get).toHaveBeenCalledTimes(1);
});

test('failure with no list yet rejects (never an empty list) and flags unreachable', async () => {
    api.get.mockImplementation(down);
    await expect(mod.getModules()).rejects.toThrow('Network Error');
    expect(mod.getModulesStatus().unreachable).toBe(true);
    expect(mod.getModulesSync()).toEqual([]);            // sync read has nothing, but the status says why
});

test('a non-list answer (proxy HTML page) is a failure, not "no modules"', async () => {
    api.get.mockReturnValueOnce(ok('<html>Service Unavailable</html>'));
    await expect(mod.getModules()).rejects.toThrow(/not a list/);
    expect(mod.getModulesStatus().unreachable).toBe(true);
});

test('a failed refresh keeps and returns the last good list', async () => {
    api.get.mockReturnValueOnce(ok([{ id: 'alphapulldown' }]));
    await mod.getModules();
    api.get.mockImplementation(down);
    expect(await mod.getModules(true)).toEqual([{ id: 'alphapulldown' }]);
    expect(mod.getModulesSync()).toEqual([{ id: 'alphapulldown' }]);
    expect(mod.getModulesStatus().unreachable).toBe(true);
});

test('retries with doubling backoff (2 s, 4 s, ... max 30 s), then announces recovery and refreshes the cache', async () => {
    api.get.mockImplementation(down);
    await expect(mod.getModules()).rejects.toThrow();
    const changed = jest.fn();
    const status = jest.fn();
    mod.onModulesChanged(changed);
    mod.onModulesStatusChanged(status);
    expect(api.get).toHaveBeenCalledTimes(1);

    await advance(1999); expect(api.get).toHaveBeenCalledTimes(1);
    await advance(1);    expect(api.get).toHaveBeenCalledTimes(2);   // after 2 s
    await advance(3999); expect(api.get).toHaveBeenCalledTimes(2);
    await advance(1);    expect(api.get).toHaveBeenCalledTimes(3);   // 4 s later
    expect(changed).not.toHaveBeenCalled();

    api.get.mockReturnValue(ok([{ id: 'slurm' }]));
    await advance(8000);                                           // 8 s later: server is back
    expect(changed).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledTimes(1);
    expect(mod.getModulesStatus().unreachable).toBe(false);
    expect(await mod.getModules()).toEqual([{ id: 'slurm' }]);                           // cache hit, no new request
    const calls = api.get.mock.calls.length;
    await advance(60000);
    expect(api.get).toHaveBeenCalledTimes(calls);                                         // retrying stopped
});

test('backoff is capped at 30 s', async () => {
    api.get.mockImplementation(down);
    await expect(mod.getModules()).rejects.toThrow();
    for (const wait of [2000, 4000, 8000, 16000, 30000, 30000]) await advance(wait);
    const n = api.get.mock.calls.length;
    await advance(30000);
    expect(api.get).toHaveBeenCalledTimes(n + 1);
});

test('login/logout (resetModules) drops the previous user\'s list and stops retrying for it', async () => {
    api.get.mockReturnValueOnce(ok([{ id: 'abcfold' }]));
    await mod.getModules();
    api.get.mockImplementation(down);
    await mod.getModules(true);
    mod.resetModules();
    expect(mod.getModulesSync()).toEqual([]);
    expect(mod.getModulesStatus().unreachable).toBe(false);
    const n = api.get.mock.calls.length;
    await advance(40000);
    expect(api.get).toHaveBeenCalledTimes(n);
    await expect(mod.getModules()).rejects.toThrow();                                     // new user, server still down: unknown, not []
});

test('a slow stale response from before a login cannot overwrite the new user\'s list or flag', async () => {
    let rejectStale;
    api.get.mockReturnValueOnce(new Promise((_, rej) => { rejectStale = rej; }));
    const stale = mod.getModules();
    mod.resetModules();
    api.get.mockReturnValueOnce(ok([{ id: 'x' }]));
    expect(await mod.getModules()).toEqual([{ id: 'x' }]);
    rejectStale(new Error('late'));
    expect(await stale).toEqual([{ id: 'x' }]);                                          // whoever asked gets the current list
    expect(mod.getModulesStatus().unreachable).toBe(false);
    expect(mod.getModulesSync()).toEqual([{ id: 'x' }]);
});
