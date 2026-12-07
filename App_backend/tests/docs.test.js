// coreApi.docs: lists and reads only the *.md files directly in the docs folder, never anything outside it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDocsService } = require('../src/core/services/docsService');

let root;
let docs;
const quiet = { error: jest.fn() };
beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-docs-test-'));
    const real = path.join(root, 'MFF-Module-Help-Documentation', 'docs');
    fs.mkdirSync(path.join(real, 'sub.md'), { recursive: true });          // a folder, despite its name
    fs.writeFileSync(path.join(real, 'B_two.md'), 'second');
    fs.writeFileSync(path.join(real, 'A_one.md'), '# One\naccents: é');
    fs.writeFileSync(path.join(real, '.hidden.md'), 'hidden');
    fs.writeFileSync(path.join(real, 'notes.txt'), 'not markdown');
    fs.writeFileSync(path.join(real, 'sub.md', 'deep.md'), 'deep');
    fs.writeFileSync(path.join(real, 'Huge.md'), 'x'.repeat(200));
    fs.writeFileSync(path.join(root, 'secret.md'), 'SECRET');
    fs.symlinkSync(path.join(root, 'secret.md'), path.join(real, 'escape.md'));
    fs.mkdirSync(path.join(root, 'MFF-core'));
    fs.symlinkSync('../MFF-Module-Help-Documentation/docs', path.join(root, 'MFF-core', 'docs'));   // exactly how a checkout has it
    docs = createDocsService({ docsDir: path.join(root, 'MFF-core', 'docs'), maxBytes: 100, logger: quiet });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

test('lists the markdown files through the docs link, sorted, with size and modification time', async () => {
    expect(await docs.available()).toBe(true);
    const list = await docs.list();
    expect(list.map((d) => d.name)).toEqual(['A_one.md', 'B_two.md']);
    expect(list[1]).toEqual({ name: 'B_two.md', size: 6, modified: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
});

test('reads one document as UTF-8 text', async () => {
    expect(await docs.read('A_one.md')).toMatchObject({ name: 'A_one.md', text: '# One\naccents: é' });
});

test('refuses everything else: paths, symlinks out of the folder, other types, folders, oversize, missing', async () => {
    const bad = ['../secret.md', '../../secret.md', path.join(root, 'secret.md'), 'sub.md/deep.md', 'sub.md', 'escape.md',
        '.hidden.md', 'notes.txt', 'Huge.md', 'nope.md', 'A_one.md\0.md', '', null, undefined, 7, ['A_one.md'], { toString: () => 'A_one.md' }];
    for (const name of bad) expect(await docs.read(name)).toBeNull();
});

test('no docs checkout beside the app: not available, empty, no error', async () => {
    fs.symlinkSync('../nothing-here/docs', path.join(root, 'MFF-core', 'dangling'));
    const none = createDocsService({ docsDir: path.join(root, 'MFF-core', 'dangling'), logger: quiet });
    quiet.error.mockClear();
    expect(await none.available()).toBe(false);
    expect(await none.list()).toEqual([]);
    expect(await none.read('A_one.md')).toBeNull();
    expect(quiet.error).not.toHaveBeenCalled();
});
