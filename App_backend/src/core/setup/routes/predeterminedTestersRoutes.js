// Admin UI equivalent of install/generate-predetermined-users.js - lets a
// developer/administrator generate a batch of predetermined test accounts, or reset the
// passwords of testers that already exist, and download either as a single .xlsx (one QR
// code image + the plain login link per row) instead of SSH-ing in to run the CLI script
// and copy a folder of PNGs off the server. Same account-creation/safety logic either way -
// both call services/predeterminedUsers.js, which refuses to run against anything but a
// 'predetermined' database or without FRONTEND_URL set. See
// docs/MFF-Core_predetermined-mode.md.
const express = require('express');
const router = express.Router();
const ExcelJS = require('exceljs');
const QRCode = require('qrcode');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const pool = require('../../config/database');
const config = require('../../config/app');
const {
    generatePredeterminedUsers,
    resetPredeterminedTesterPasswords,
    getTesterLoginStatus,
    setTesterLoginStatus,
    buildAutoLoginUrl,
    DEFAULT_ROLE
} = require('../../services/predeterminedUsers');
const { isDeveloper } = require('../../services/developerAccounts');

const staffOnly = [authenticateToken, checkRole(['developer', 'administrator'])];

// Shared by /generate (new accounts) and /reset-passwords (existing accounts, new
// passwords) - both end up with the exact same {username, password, role} + loginUrl shape,
// so the workbook itself is built in exactly one place.
async function buildTestersWorkbook(accounts, loginUrl) {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Testers');
    sheet.columns = [
        { header: 'QR Code', key: 'qr', width: 20 },
        { header: 'Login Link', key: 'login', width: 45 },
        { header: 'Username', key: 'username', width: 16 },
        { header: 'Password', key: 'password', width: 16 },
        { header: 'Role', key: 'role', width: 16 },
        { header: 'Email', key: 'email', width: 30 }
    ];
    sheet.getRow(1).font = { bold: true };

    for (let i = 0; i < accounts.length; i++) {
        const { username, password, role } = accounts[i];
        const rowNumber = i + 2;
        const autoLoginUrl = buildAutoLoginUrl(loginUrl, username, password);
        sheet.getRow(rowNumber).height = 80;
        sheet.getCell(`B${rowNumber}`).value = autoLoginUrl;
        sheet.getCell(`C${rowNumber}`).value = username;
        sheet.getCell(`D${rowNumber}`).value = password;
        sheet.getCell(`E${rowNumber}`).value = role;
        sheet.getCell(`F${rowNumber}`).value = '';

        // The QR payload is the bare URL and nothing else - a phone camera's built-in
        // scanner only offers to open a QR as a link when the whole payload is a valid
        // URL; appending extra text (as this used to) makes most scanners show it as
        // plain text instead and also lengthens the payload, shrinking the module size
        // at a given image size. Username/password are already in their own columns for
        // anyone who needs to type them in by hand.
        const qrBuffer = await QRCode.toBuffer(autoLoginUrl, { width: 300, margin: 2 });
        const imageId = workbook.addImage({ buffer: qrBuffer, extension: 'png' });
        sheet.addImage(imageId, {
            tl: { col: 0, row: rowNumber - 1 },
            ext: { width: 100, height: 100 }
        });
    }

    return workbook;
}

function sendWorkbook(res, workbook) {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="predetermined-testers.xlsx"');
    return workbook.xlsx.write(res).then(() => res.end());
}

router.post('/generate', ...staffOnly, async (req, res) => {
    try {
        if (config.deploymentMode !== 'predetermined') {
            return res.status(403).json({
                success: false,
                message: 'This deployment is not running in predetermined mode - see docs/MFF-Core_predetermined-mode.md.'
            });
        }

        const count = parseInt(req.body.count, 10);
        if (!Number.isInteger(count) || count < 1) {
            return res.status(400).json({ success: false, message: 'count must be a positive integer' });
        }
        const role = (req.body.role || DEFAULT_ROLE).trim();
        if (role === 'developer' && !isDeveloper(req.user)) {   // any other spelling is no role at all (rolesService.findRole)
            return res.status(403).json({ success: false, message: 'Only a developer can create accounts with the developer role.' });
        }

        const { created, failed, loginUrl } = await generatePredeterminedUsers(pool, { count, role });
        if (failed.length) {
            console.error('Some predetermined testers failed to create:', failed);
        }

        const workbook = await buildTestersWorkbook(created, loginUrl);
        await sendWorkbook(res, workbook);
    } catch (err) {
        console.error('Error generating predetermined testers:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// Resets the password of every existing tester### account and downloads the new
// credentials - creates nothing, deletes nothing, only overwrites password_hash on rows
// that already exist. The only way to recover usable credentials for testers whose
// original password was never saved anywhere, since it's stored as a one-way hash.
router.post('/reset-passwords', ...staffOnly, async (req, res) => {
    try {
        if (config.deploymentMode !== 'predetermined') {
            return res.status(403).json({
                success: false,
                message: 'This deployment is not running in predetermined mode - see docs/MFF-Core_predetermined-mode.md.'
            });
        }

        const { reset, failed, loginUrl } = await resetPredeterminedTesterPasswords(pool, { includeDevelopers: isDeveloper(req.user) });
        if (failed.length) {
            console.error('Some predetermined tester passwords failed to reset:', failed);
        }
        if (!reset.length) {
            return res.status(404).json({ success: false, message: 'No existing tester### accounts found.' });
        }

        const workbook = await buildTestersWorkbook(reset, loginUrl);
        await sendWorkbook(res, workbook);
    } catch (err) {
        console.error('Error resetting predetermined tester passwords:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// Reports whether tester### logins are currently open - drives the on/off switch on the
// Testers tab. Only ever touches tester### accounts (see predeterminedUsers.js), never any
// other user.
router.get('/logins-status', ...staffOnly, async (req, res) => {
    try {
        if (config.deploymentMode !== 'predetermined') {
            return res.status(403).json({
                success: false,
                message: 'This deployment is not running in predetermined mode - see docs/MFF-Core_predetermined-mode.md.'
            });
        }
        const status = await getTesterLoginStatus(pool);
        res.json({ success: true, ...status });
    } catch (err) {
        console.error('Error reading tester login status:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post('/logins', ...staffOnly, async (req, res) => {
    try {
        if (config.deploymentMode !== 'predetermined') {
            return res.status(403).json({
                success: false,
                message: 'This deployment is not running in predetermined mode - see docs/MFF-Core_predetermined-mode.md.'
            });
        }
        if (typeof req.body.enabled !== 'boolean') {
            return res.status(400).json({ success: false, message: 'enabled must be true or false' });
        }
        const result = await setTesterLoginStatus(pool, req.body.enabled, { includeDevelopers: isDeveloper(req.user) });
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('Error setting tester login status:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
