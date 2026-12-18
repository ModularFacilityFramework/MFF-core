// A module whose code is on disc but was never installed is "not installed": no unfinished-update reasons. Only a
// failed Install/Update job that was really recorded (with its own error) is reported.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createModuleHealth } = require('../src/core/services/moduleHealth');

let top;
let installed;
const make = () => createModuleHealth({
    stateFile: path.join(top, 'state.json'), frontendDir: path.join(top, 'front'), moduleDirOf: (id) => path.join(top, id),
    production: true, loadState: () => null, isRegistered: () => false, wasInstalled: () => installed
});

beforeEach(() => {
    top = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-health-'));
    fs.mkdirSync(path.join(top, 'ccp4cloud'));
    installed = false;
});
afterEach(() => fs.rmSync(top, { recursive: true, force: true }));

test('code on disc, never installed, nothing failed: no reasons', () => {
    expect(make().reasons('ccp4cloud')).toEqual([]);
});

test('never installed but its install really failed: only that job\'s error', () => {
    const health = make();
    health.recordFailure('ccp4cloud', 'npm', 'npm ci failed');
    const reasons = health.reasons('ccp4cloud');
    expect(reasons[0]).toMatchObject({ code: 'failed' });
    expect(reasons[0].message).toMatch(/npm ci failed/);
});

test('installed but not loaded by the running backend: says so in plain words, no commit ids', () => {
    installed = true;
    const reasons = make().reasons('ccp4cloud');
    expect(reasons.map((r) => r.code)).toEqual(['loaded']);
    expect(reasons[0].message).toBe('the running backend has not loaded it yet');
});
