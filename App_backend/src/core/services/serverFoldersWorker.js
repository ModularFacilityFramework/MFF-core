// Reads one folder for serverFoldersService.js, in a process of its own: a dead disk can only hang this process, which
// the service then gives up on. Takes { mode: 'list' | 'check', root, path, exclude, maxFolders } as JSON on stdin and
// writes the answer as JSON on stdout. Folder names only: no file under the root is opened.
//
// One entry must never make its folder unopenable. So listing a folder never looks into another disk mounted in it (a
// network disk that hangs or refuses): which entries are mount points is read from the kernel's own list, and those are
// shown without being looked at. An entry that cannot be looked at is left out; the rest are listed.
//
// No link below the root is ever followed: the path is walked one folder at a time, each taken hold of through the one
// before it with flags that refuse a link. What is then read is that very folder, whatever is renamed or replaced by a
// link meanwhile. Linux only (/proc/self/fd).
const nodeFs = require('fs');

// O_PATH (Node does not export it; the same value on x86_64 and arm64) takes hold of a folder without reading it, so a
// folder that may only be passed through can be passed through.
const O_PATH = 0o10000000;
const NOT_FOUND = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG']);
const DENIED = new Set(['EACCES', 'EPERM']);

const under = (path, base) => base === '/' || path === base || path.startsWith(`${base}/`);
const parentOf = (path) => path.slice(0, path.lastIndexOf('/')) || '/';
const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);

// The names in `folder` (its real path) on which something is mounted. From /proc/self/mountinfo, so no disk is asked.
// A space, tab, line break or backslash in a path is written there as \ooo.
function mountsIn(folder, fs) {
    const names = new Set();
    try {
        for (const line of fs.readFileSync('/proc/self/mountinfo', 'utf8').split('\n')) {
            const at = (line.split(' ')[4] || '').replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
            if (at !== '/' && at.startsWith('/') && parentOf(at) === folder) names.add(baseOf(at));
        }
    } catch (_) { /* no list: every entry is treated as an ordinary one */ }
    return names;
}

// path and exclude arrive already checked as text by the service: under the root, no ".", ".." or hidden part.
function readFolder({ mode, root, path, exclude = [], maxFolders = 5000 }, fs = nodeFs) {
    const flags = O_PATH | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
    let folder = null;
    try {
        // The root itself is the one path that may be a link (some systems keep /home elsewhere).
        const realRoot = fs.realpathSync(root);
        if (realRoot === '/') return { ok: false, reason: 'error' };
        // An excluded place may also be written the way it is really reached.
        const excluded = exclude.map((e) => (realRoot !== root && under(e, realRoot) && e !== '/' ? root + e.slice(realRoot.length) : e));
        if (excluded.some((e) => under(path, e))) return { ok: false, reason: 'not_found' };

        folder = fs.openSync(realRoot, flags);
        for (const name of path.slice(root.length).split('/').filter(Boolean)) {
            const next = fs.openSync(`/proc/self/fd/${folder}/${name}`, flags);
            fs.closeSync(folder);
            folder = next;
        }
        const here = `/proc/self/fd/${folder}`;
        if (mode === 'check') {
            // choosable only if it could also be listed
            fs.closeSync(fs.openSync(here, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY));
            return { ok: true };
        }

        const skip = new Set(excluded.filter((e) => parentOf(e) === path).map(baseOf));
        // No link below the root was passed, so this is the folder's real path, as the kernel's mount list writes it.
        const mounted = mountsIn(`${realRoot}${path.slice(root.length)}`, fs);
        const shown = (name) => !name.startsWith('.') && !name.includes('\uFFFD');   // hidden; not valid UTF-8
        let names = null;
        if (!skip.size && !mounted.size) {
            // The types come with the names, so no folder in here is looked at (a link is not a folder here). Where a file
            // system gives no types, Node looks at each entry, and one that fails fails the whole call: then, below.
            try {
                names = fs.readdirSync(here, { withFileTypes: true }).filter((d) => shown(d.name) && d.isDirectory()).map((d) => d.name);
            } catch (_) { /* read the names alone; if the folder itself is the trouble, that fails too */ }
        }
        if (!names) {
            // Names only, then one entry at a time. Never looked at: an excluded entry, and a mount point (asking about
            // it would ask the disk mounted there; what is mounted under /home is a folder).
            names = fs.readdirSync(here).filter((name) => {
                if (!shown(name) || skip.has(name)) return false;
                if (mounted.has(name)) return true;
                try { return fs.lstatSync(`${here}/${name}`).isDirectory(); } catch (_) { return false; }
            });
        }
        const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
        names.sort(order.compare);
        return { ok: true, names: names.slice(0, maxFolders), truncated: names.length > maxFolders };
    } catch (err) {
        if (NOT_FOUND.has(err.code)) return { ok: false, reason: 'not_found' };
        if (DENIED.has(err.code)) return { ok: false, reason: 'denied' };
        return { ok: false, reason: 'error', detail: String(err.code || err.message) };
    } finally {
        if (folder !== null) { try { fs.closeSync(folder); } catch (_) { /* the process ends anyway */ } }
    }
}

module.exports = { readFolder };

if (require.main === module) {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => {
        let answer;
        try { answer = readFolder(JSON.parse(input)); } catch (_) { answer = { ok: false, reason: 'error' }; }
        process.stdout.write(JSON.stringify(answer));
    });
}
