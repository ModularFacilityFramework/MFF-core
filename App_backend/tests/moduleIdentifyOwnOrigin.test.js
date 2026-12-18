// An embedded program (embeddedApp.js) is served on MFF's own address: its path stops being an "origin": "apps" path.
const { createModuleIdentifyService } = require('../src/core/services/moduleIdentify');

test('useOwnOrigin takes a path off the apps-only list; other apps paths stay', () => {
    const identify = createModuleIdentifyService({ loadActiveUser: async () => null });
    identify.declareApps('m', ['/app', '/other']);
    identify.register('m', ['/app', '/other'], '/app', { identify: () => 1 });
    expect(identify.isAppsOnly('m', '/app/x')).toBe(true);
    identify.useOwnOrigin('m', '/app');
    expect(identify.isAppsOnly('m', '/app/x')).toBe(false);
    expect(identify.allowsOnApps('m', '/app/x')).toBe(false);
    expect(identify.appsPaths('m')).toEqual(['/other']);
    expect(identify.isAppsOnly('m', '/other/y')).toBe(true);
});

test('a module that never declared apps paths is not affected', () => {
    const identify = createModuleIdentifyService({ loadActiveUser: async () => null });
    expect(() => identify.useOwnOrigin('none', '/app')).not.toThrow();
    expect(identify.appsPaths('none')).toEqual([]);
});
