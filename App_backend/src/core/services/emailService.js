const nodemailer = require('nodemailer');
const { execFile } = require('child_process');
require('dotenv').config();

// Email configuration
const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '25'),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_AUTH === 'true' ? {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
    } : false,
    tls: {
        rejectUnauthorized: process.env.SMTP_REJECT_UNAUTHORIZED !== 'false'
    }
});

// Links in emails are built from config.frontendUrl via utils/emailLinks.js
const SYSTEM_EMAIL = process.env.SYSTEM_EMAIL || 'system@example.com';
const MAIL_ADMIN_EMAIL = process.env.MAIL_ADMIN_EMAIL;

/**
 * Send email using SMTP
 * @param {Object} options - Email options
 * @param {string|string[]} options.to - Recipient email, or several (all see each other)
 * @param {string|string[]} [options.cc] - Copy recipients, shown to everyone
 * @param {string} options.subject - Email subject
 * @param {string} options.html - Email HTML content
 * @param {string} [options.text] - Plain-text version of the same message (the other part of the e-mail)
 * @param {string} [options.from] - Sender email (defaults to system email)
 * @param {object[]} [options.attachments] - Files: [{ filename, content, contentType }]
 * @returns {Promise} - Nodemailer send result
 */
const sendEmail = async (options) => {
    const { to, cc, subject, html, text, attachments, from = process.env.FROM_EMAIL } = options;
    const shown = cc && cc.length ? `${to} (cc ${cc})` : `${to}`;

    console.log(`Sending email to: ${shown}, subject: ${subject}`);

    try {
        const result = await transporter.sendMail({
            from,
            to,
            ...(cc && cc.length ? { cc } : {}),
            subject,
            html,
            ...(text ? { text } : {}),
            ...(attachments && attachments.length ? { attachments } : {})
        });
        console.log(`Email sent successfully to ${shown}`);
        return result;
    } catch (error) {
        console.error(`Failed to send email to ${shown}:`, error.message);
        throw error;
    }
};

/**
 * Send email using local mail command
 * @param {string} to - Recipient email
 * @param {string} subject - Email subject
 * @param {string} body - Email body (plain text)
 * @returns {Promise} - Result of mail command
 */
const EMAIL_RE = /^[^\s@"'`$;|&<>]+@[^\s@"'`$;|&<>]+\.[^\s@"'`$;|&<>]+$/;

const sendLocalMail = (to, subject, body) => {
    return new Promise((resolve, reject) => {
        if (typeof to !== 'string' || !EMAIL_RE.test(to) || to.startsWith('-')) {
            return reject(new Error('Invalid recipient address'));
        }

        const child = execFile('mail', ['-s', subject, to], (error, stdout, stderr) => {
            if (error) {
                console.log(`Failed to send local mail to ${to}:`, error.message);
                reject(error);
            } else {
                console.log(`Local mail sent successfully to ${to}`);
                resolve(stdout);
            }
        });
        child.stdin.write(body);
        child.stdin.end();
    });
};

module.exports = {
    sendEmail,
    sendLocalMail,
    SYSTEM_EMAIL,
    MAIL_ADMIN_EMAIL
};