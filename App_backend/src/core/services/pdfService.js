// A page of HTML turned into a PDF by a Chrome or Chromium that is already on the server (CHROME_PATH in .env, or found
// by its usual names). A deployment without one still works: htmlToPdf says why, and the caller goes on without a PDF.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const TIMEOUT_MS = 90 * 1000;

const runnable = (file) => {
    try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
    } catch (_) {
        return false;
    }
};

// -> the program's path, or null
function findChrome(env = process.env) {
    if (env.CHROME_PATH) return runnable(env.CHROME_PATH) ? env.CHROME_PATH : null;
    const folders = [...String(env.PATH || '').split(path.delimiter), '/usr/bin'].filter(Boolean);
    for (const name of NAMES) {
        const found = folders.map((folder) => path.join(folder, name)).find(runnable);
        if (found) return found;
    }
    return null;
}

// The page must not need the network: the report brings its own styles and drawings and forbids everything else.
async function htmlToPdf(html, { chrome = findChrome(), timeoutMs = TIMEOUT_MS } = {}) {
    if (!chrome) throw new Error('no Chrome or Chromium was found on the server');
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mff-pdf-'));
    try {
        const page = path.join(folder, 'page.html');
        const out = path.join(folder, 'page.pdf');
        await fs.promises.writeFile(page, html, { mode: 0o600 });
        const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
            '--disable-background-networking', '--disable-sync', `--user-data-dir=${path.join(folder, 'profile')}`,
            '--no-pdf-header-footer', `--print-to-pdf=${out}`, pathToFileURL(page).href];
        await new Promise((resolve, reject) => {
            execFile(chrome, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 }, (err, _stdout, stderr) => {
                if (!err) return resolve();
                if (err.killed) return reject(new Error('Chrome did not finish in time'));
                const last = String(stderr || '').trim().split('\n').pop();
                return reject(new Error(`Chrome could not make the PDF${last ? `: ${last.slice(0, 200)}` : ''}`));
            });
        });
        const pdf = await fs.promises.readFile(out).catch(() => null);
        if (!pdf || pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Chrome made no PDF');
        return pdf;
    } finally {
        // Chrome's helpers can still be writing into the profile for a moment
        await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
    }
}

module.exports = { htmlToPdf, findChrome };
