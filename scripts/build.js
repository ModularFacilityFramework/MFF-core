#!/usr/bin/env node
// Single entry point for building the production frontend. Reads
// PUBLIC_URL_PATH from App_backend/.env and passes it through as both
// PUBLIC_URL and REACT_APP_BASENAME automatically - a plain `npm run build`
// inside App_frontend builds for root paths unless both of those are set by
// hand every time, which has broken this exact production deployment twice
// already this session from a forgotten env var. This script exists so that
// mistake can't happen again: `npm run build` from the repo root always
// builds correctly for wherever this checkout is actually configured to
// deploy, no env vars to remember.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.join(__dirname, '..');
const envPath = path.join(repoRoot, 'App_backend', '.env');

function readEnvVar(name, fallback) {
    if (!fs.existsSync(envPath)) return fallback;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const match = line.match(new RegExp(`^${name}=(.*)$`));
        if (match) return match[1].trim() || fallback;
    }
    return fallback;
}

const publicUrlPath = readEnvVar('PUBLIC_URL_PATH', '/');

console.log(`Building frontend for PUBLIC_URL_PATH=${publicUrlPath} ...`);

const result = spawnSync('npm', ['run', 'build'], {
    cwd: path.join(repoRoot, 'App_frontend'),
    stdio: 'inherit',
    env: {
        ...process.env,
        PUBLIC_URL: publicUrlPath,
        REACT_APP_BASENAME: publicUrlPath
    }
});

process.exit(result.status ?? 1);
