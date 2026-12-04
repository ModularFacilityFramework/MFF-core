// Is there a Linux account on this server with a given user name? Shown to whoever approves a registration. Read only:
// `getent passwd` asks every source the server itself uses (local files, LDAP, SSSD), and no shell is involved.
const { execFile } = require('child_process');
const path = require('path');

const TIMEOUT_MS = 5000;
const NOT_FOUND = 2;   // getent's own exit code for "no such entry"
// An account no person signs in with: a system or service uid, or a shell that refuses to sign in.
const FIRST_PERSON_UID = 1000;
const NO_SIGN_IN_SHELLS = ['nologin', 'false'];
const isSystem = (uid, shell) => !(Number(uid) >= FIRST_PERSON_UID) || NO_SIGN_IN_SHELLS.includes(path.basename(String(shell || '').trim()));

const getent = (name) => new Promise((resolve) => {
    execFile('getent', ['passwd', '--', name], { timeout: TIMEOUT_MS, encoding: 'utf8' }, (err, stdout) => {
        resolve({ code: err ? err.code : 0, stdout: stdout || '' });
    });
});

// A name no Linux account can have (it would also be misread in a passwd line).
const impossible = (name) => !name || /[:/\s\0]/.test(name);

// -> { status: 'found', account, full_name, system } | { status: 'none' } | { status: 'unknown' } (the server could not tell)
async function lookupLinuxAccount(username, run = getent) {
    const name = String(username || '');
    if (impossible(name)) return { status: 'none' };
    let result;
    try { result = await run(name); } catch (err) { return { status: 'unknown' }; }
    if (result.code === NOT_FOUND) return { status: 'none' };
    if (result.code !== 0) return { status: 'unknown' };
    const fields = result.stdout.split('\n')[0].split(':');
    const account = fields[0];
    // getent also reads a number as a user id: only an entry with this very name counts (some directories ignore case).
    if (!account || account.toLowerCase() !== name.toLowerCase()) return { status: 'none' };
    // The full name is the first part of the GECOS field; it may be empty.
    return { status: 'found', account, full_name: (fields[4] || '').split(',')[0].trim(), system: isSystem(fields[2], fields[6]) };
}

module.exports = { lookupLinuxAccount };
