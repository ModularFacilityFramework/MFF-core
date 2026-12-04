const express = require('express');
const router = express.Router();
const { sendLocalMail } = require('../services/emailService');
const { authenticateToken, checkRole } = require('../middleware/auth');

/**
 * @route POST /send-local-mail
 * @desc Send email using local mail command
 * @access Private
 */
router.post('/send-local-mail', authenticateToken, checkRole(['developer', 'administrator']), async (req, res) => {
    const { to, subject, body } = req.body;

    if (!to || !subject || !body) {
        return res.status(400).json({
            success: false,
            message: 'Missing required fields: to, subject, body'
        });
    }

    try {
        await sendLocalMail(to, subject, body);
        res.json({
            success: true,
            message: 'Local mail sent successfully'
        });
    } catch (err) {
        console.error('Local mail error:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to send local mail',
            error: err.message
        });
    }
});

module.exports = router;