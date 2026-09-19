#!/usr/bin/env node
// Single entry point for building the production frontend. Reads
// PUBLIC_URL_PATH and API_BASE_PATH from App_backend/.env and passes them
// through to the build automatically - a plain `npm run build` inside
// App_frontend builds for root paths / the default '/api' base path unless
// these are set by hand every time, which has broken production deployments
// from a forgotten env var. This script exists so that mistake can't happen
// again: `npm run build` from the repo root always builds correctly for
// wherever this checkout is actually configured to deploy, no env vars to
// remember.
//
// REACT_APP_API_BASE_PATH specifically closes a real gap found the first
// time a second, non-default API_BASE_PATH deployment was ever built: the
// frontend's very first bootstrap call (before it has fetched anything from
// the backend) has nothing to go on except this build-time value
// (App_frontend/src/core/config/appConfig.js's DEFAULT_CONFIG, App_frontend/
// src/core/api/client.js's getBaseURL() fallback) - without it, that first
// call always goes to the literal default '/api', which only happens to be
// correct if the backend's own API_BASE_PATH is also literally '/api'.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.join(__dirname, '..');
const envPath = path.join(repoRoot, 'App_backend', '.env');

// Matches dotenv's own last-value-wins behavior for a duplicate key (dotenv is
// what App_backend/src/core/config/app.js actually uses to read this same file)
// - this function used to return on the first match, which silently disagreed
// with the backend whenever a key appeared twice in .env (e.g. edited by
// appending a corrected line instead of replacing the original one), with no
// error or warning either side.
function readEnvVar(name, fallback) {
    if (!fs.existsSync(envPath)) return fallback;
    let value;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
        const match = line.match(new RegExp(`^${name}=(.*)$`));
        if (match) value = match[1].trim();
    }
    return value || fallback;
}

const publicUrlPath = readEnvVar('PUBLIC_URL_PATH', '/');
const apiBasePath = readEnvVar('API_BASE_PATH', '/api');

console.log(`Building frontend for PUBLIC_URL_PATH=${publicUrlPath} API_BASE_PATH=${apiBasePath} ...`);

const result = spawnSync('npm', ['run', 'build'], {
    cwd: path.join(repoRoot, 'App_frontend'),
    stdio: 'inherit',
    env: {
        ...process.env,
        PUBLIC_URL: publicUrlPath,
        REACT_APP_BASENAME: publicUrlPath,
        REACT_APP_API_BASE_PATH: apiBasePath
    }
});

process.exit(result.status ?? 1);
