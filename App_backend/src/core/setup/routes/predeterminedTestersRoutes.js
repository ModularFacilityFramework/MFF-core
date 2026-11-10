// Admin UI equivalent of install/generate-predetermined-users.js - lets a
// developer/administrator generate a batch of predetermined test accounts and
// download them as a single .xlsx (one QR code image + the plain login link per
// row) instead of SSH-ing in to run the CLI script and copy a folder of PNGs off
// the server. Same account-creation/safety logic either way - both call
// services/predeterminedUsers.js, which refuses to run against anything but a
// 'predetermined' database or without FRONTEND_URL set. See
// docs/MFF-Core_predetermined-mode.md.
const express = require('express');
const router = express.Router();
const ExcelJS = require('exceljs');
const QRCode = require('qrcode');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const pool = require('../../config/database');
const config = require('../../config/app');
const { generatePredeterminedUsers, DEFAULT_ROLE } = require('../../services/predeterminedUsers');

const staffOnly = [authenticateToken, checkRole(['developer', 'administrator'])];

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

        const { created, failed, loginUrl } = await generatePredeterminedUsers(pool, { count, role });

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

        for (let i = 0; i < created.length; i++) {
            const { username, password, role: createdRole } = created[i];
            const rowNumber = i + 2;
            sheet.getRow(rowNumber).height = 80;
            sheet.getCell(`B${rowNumber}`).value = loginUrl;
            sheet.getCell(`C${rowNumber}`).value = username;
            sheet.getCell(`D${rowNumber}`).value = password;
            sheet.getCell(`E${rowNumber}`).value = createdRole;
            sheet.getCell(`F${rowNumber}`).value = '';

            const qrBuffer = await QRCode.toBuffer(
                `Login: ${loginUrl}\nUsername: ${username}\nPassword: ${password}`,
                { width: 200, margin: 1 }
            );
            const imageId = workbook.addImage({ buffer: qrBuffer, extension: 'png' });
            sheet.addImage(imageId, {
                tl: { col: 0, row: rowNumber - 1 },
                ext: { width: 100, height: 100 }
            });
        }

        if (failed.length) {
            console.error('Some predetermined testers failed to create:', failed);
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="predetermined-testers.xlsx"');
        await workbook.xlsx.write(res);
        res.end();
    } catch (err) {
        console.error('Error generating predetermined testers:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
