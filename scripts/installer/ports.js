'use strict';
// Finds the TCP ports already taken on this machine so the installer can suggest a free
// backend port and refuse a taken one. Three sources:
//   - ports listening right now (ss -ltn),
//   - ports that Apache forwards to on localhost (ProxyPass / ProxyPassReverse targets in
//     sites-enabled and conf-enabled),
//   - ports of other MFF-core deployments (systemd units whose WorkingDirectory is an
//     App_backend folder; the BACKEND_PORT of its .env is read - nothing else from that file).
// The parsers are pure so they can be tested; collectTakenPorts does the reading.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { parseEnvText } = require('./envfile');

const DEFAULT_START = 5000;

// `ss -ltnpH` line: LISTEN 0 511 127.0.0.1:5000 0.0.0.0:* users:(("node",pid=12,fd=19))
function parseSsListening(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 5 || cols[0] !== 'LISTEN') continue;
        const m = /:(\d+)$/.exec(cols[3]);
        if (!m) continue;
        const proc = /\(\("([^"]+)"/.exec(line);
        out.push({ port: Number(m[1]), process: proc ? proc[1] : '' });
    }
    return out;
}

// ProxyPass / ProxyPassReverse / ProxyPassMatch targets that name a local port.
function parseApachePorts(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith('#')) continue;
        const m = /^ProxyPass(?:Reverse|Match)?\s+.*?https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/i.exec(t);
        if (m) out.push(Number(m[1]));
    }
    return out;
}

function parseUnitWorkDir(text) {
    const m = /^\s*WorkingDirectory\s*=\s*(.+?)\s*$/m.exec(String(text || ''));
    return m ? m[1] : null;
}

// Path of a system file under the scan root. The root is `/` for a real run (an empty root used to
// make these paths relative to the current folder, so nothing was ever found); a tests/staging run
// passes a folder that holds an etc/ tree.
function etcPath(scanRoot, ...parts) {
    return path.join(scanRoot || '/', ...parts);
}

function listFiles(dir, filter) {
    try {
        return fs.readdirSync(dir).filter(filter).map((f) => path.join(dir, f));
    } catch (e) {
        return [];
    }
}

function readText(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}

// Like readText, but reports a file that exists and cannot be read (permissions), so that is not a silent miss.
function readTextNoting(file, notes, what) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (e) {
        if (e.code === 'EACCES') notes.push(`${what} could not be read (permission denied on ${file}).`);
        return '';
    }
}

function listeningPorts(run) {
    for (const args of [['-ltnpH'], ['-ltnH']]) {
        const r = run('ss', args);
        if (r && r.status === 0) return parseSsListening(r.stdout);
    }
    return null; // ss missing or failing: unknown, not "nothing"
}

// Other MFF-core deployments on this machine: systemd units whose WorkingDirectory is an
// App_backend folder that holds src/core/index.js. The one at ownDir is left out.
function findOtherDeployments({ scanRoot = '/', ownDir = '' } = {}) {
    const out = [];
    const unitDir = etcPath(scanRoot, 'etc/systemd/system');
    for (const file of listFiles(unitDir, (f) => f.endsWith('.service'))) {
        const workDir = parseUnitWorkDir(readText(file));
        if (!workDir || path.basename(workDir) !== 'App_backend') continue;
        if (ownDir && path.resolve(workDir) === path.resolve(ownDir)) continue;
        if (!fs.existsSync(path.join(workDir, 'src', 'core', 'index.js'))) continue;
        out.push({ unit: path.basename(file), workDir });
    }
    return out;
}

// -> { entries: [{port, what}], notes: [string] }. The caller's own deployment is left out:
// its current port (ownPort) and its own unit (ownDir) count as free on a re-run.
function collectTakenPorts({ scanRoot = '/', ownDir = '', ownPort = '', run } = {}) {
    const runner = run || ((cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }));
    const entries = [];
    const notes = [];

    const listening = listeningPorts(runner);
    if (listening === null) notes.push('Could not run "ss", so ports that are listening right now were not checked.');
    else for (const l of listening) entries.push({ port: l.port, what: l.process ? `in use right now by "${l.process}"` : 'in use right now' });

    const apacheDirs = ['sites-enabled', 'conf-enabled'].map((d) => etcPath(scanRoot, 'etc/apache2', d));
    for (const dir of apacheDirs) {
        for (const file of listFiles(dir, (f) => !f.startsWith('.'))) {
            for (const port of parseApachePorts(readText(file))) {
                entries.push({ port, what: `forwarded to by Apache (${path.basename(dir)}/${path.basename(file)})` });
            }
        }
    }

    for (const dep of findOtherDeployments({ scanRoot, ownDir })) {
        const env = parseEnvText(readTextNoting(path.join(dep.workDir, '.env'), notes, `The port of ${dep.unit}`)).map;
        if (/^\d+$/.test(env.BACKEND_PORT || '')) {
            entries.push({ port: Number(env.BACKEND_PORT), what: `used by another MFF-core deployment (${dep.unit}, ${path.dirname(dep.workDir)})` });
        }
    }

    const own = /^\d+$/.test(String(ownPort)) ? Number(ownPort) : null;
    return { entries: entries.filter((e) => e.port !== own), notes };
}

function takenMap(ports) {
    const map = new Map();
    for (const e of (ports && ports.entries) || []) {
        if (!map.has(e.port)) map.set(e.port, []);
        if (!map.get(e.port).includes(e.what)) map.get(e.port).push(e.what);
    }
    return map;
}

function nextFreePort(ports, start = DEFAULT_START) {
    const map = takenMap(ports);
    for (let p = start; p <= 65535; p++) if (!map.has(p)) return p;
    return null;
}

// Plain-English list for the question. Ports used by Apache or another MFF-core deployment, and
// every taken port in the stretch the installer would suggest from, are listed; the many other
// listening ports on a busy machine are only counted (they are all checked either way).
function describeTaken(ports, { start = DEFAULT_START, window = 25, max = 12 } = {}) {
    const map = takenMap(ports);
    const all = [...map.keys()].filter((p) => p >= 1024).sort((x, y) => x - y);
    if (!all.length) return '';
    const ours = (p) => map.get(p).some((w) => !w.startsWith('in use right now'));
    const key = all.filter((p) => ours(p) || (p >= start && p < start + window));
    const shown = key.slice(0, max).map((p) => `${p}: ${map.get(p).join('; ')}`);
    const rest = all.length - Math.min(key.length, max);
    const head = map.has(start) ? `The usual port ${start} is already taken. ` : '';
    const list = shown.length ? `Taken ports that matter here - ${shown.join(' | ')}${key.length > max ? ` | ... and ${key.length - max} more` : ''}. ` : '';
    const others = rest > 0 ? `${rest} other port${rest === 1 ? ' is' : 's are'} in use by unrelated programs; they are checked too.` : '';
    return (head + list + others).trim();
}

function takenMessage(port, ports) {
    const map = takenMap(ports);
    if (!map.has(port)) return null;
    const free = nextFreePort(ports, port + 1);
    return `Port ${port} is already taken (${map.get(port).join('; ')}). Choose another${free ? ` - ${free} is free` : ''}.`;
}

module.exports = {
    etcPath, readTextNoting, findOtherDeployments, DEFAULT_START, parseSsListening, parseApachePorts, parseUnitWorkDir, collectTakenPorts,
    takenMap, nextFreePort, describeTaken, takenMessage
};
