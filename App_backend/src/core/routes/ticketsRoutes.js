const express = require('express');
const router = express.Router();
const { authenticateToken, checkRole } = require('../middleware/auth');
const pool = require('../config/database');
const { sendEmail, sendLocalMail } = require('../services/emailService');
const { createEmailTemplate } = require('../templates/emailTemplates');
const { supportUrl } = require('../utils/emailLinks');

// Link line for the plain-text ticket emails (sendLocalMail). Empty when
// FRONTEND_URL is unset, so the email just omits it.
const ticketLinkLine = () => {
    const url = supportUrl();
    return url ? `Open Support to view or reply: ${url}\n\n` : '';
};

// Roles that can view and manage everyone's tickets; everyone else only sees/responds to their own
const TICKET_STAFF_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'facility_superuser'];
const isTicketStaff = (req) => (req.user.roles || []).some(role => TICKET_STAFF_ROLES.includes(role));

// Get all tickets
router.get('/', authenticateToken, async (req, res) => {
    let conn;
    try {
        conn = await pool.getConnection();
        const staff = isTicketStaff(req);
        const query = `
            SELECT
                t.*,
                u.username as user_name,
                u.email as user_email,
                COALESCE(assigned_user.username, 'Unassigned') as assigned_to,
                DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i') as created_date
            FROM core_tickets t
            LEFT JOIN setup_users u ON t.user_id = u.id
            LEFT JOIN setup_users assigned_user ON t.assigned_to_id = assigned_user.id
            ${staff ? '' : 'WHERE t.user_id = ?'}
            ORDER BY t.created_at DESC
        `;
        const tickets = await conn.query(query, staff ? [] : [req.user.id]);
        res.json(tickets);
    } catch (err) {
        console.error('Error fetching tickets:', err);
        res.status(500).json({ error: 'Failed to fetch tickets' });
    } finally {
        if (conn) conn.release();
    }
});

// Create a new ticket
router.post('/', authenticateToken, async (req, res) => {
    let conn;
    try {
        const { title, category, priority, description } = req.body;
        const userId = req.user.id;

        if (!title || !description) {
            return res.status(400).json({ error: 'Title and description are required' });
        }

        conn = await pool.getConnection();
        const query = `
            INSERT INTO core_tickets (user_id, title, category, priority, description, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'open', NOW())
        `;

        const result = await conn.query(query, [userId, title, category, priority, description]);
        const ticketId = result.insertId;

        // Send response immediately without waiting for emails
        res.status(201).json({
            success: true,
            message: 'Ticket created successfully',
            ticketId: result.insertId
        });

        // Send emails asynchronously after response (don't await)
        const ticketIdForEmail = ticketId;
        const userIdForEmail = userId;
        const titleForEmail = title;
        const categoryForEmail = category;
        const priorityForEmail = priority;
        const descriptionForEmail = description;

        setImmediate(async () => {
            let emailConn;
            try {
                emailConn = await pool.getConnection();

                // Get user info for email
                const userRows = await emailConn.query('SELECT username, email, first_name, last_name FROM setup_users WHERE id = ?', [userIdForEmail]);
                const user = userRows[0];

                // Get facility name from preferences or use default
                const facilityName = process.env.FACILITY_NAME || 'Facility Management';

                // Send email to user confirming ticket creation
                try {
                    const userEmailBody = `Hello ${user.first_name} ${user.last_name},

Your support ticket has been created successfully and is now being reviewed by our team.

Ticket Details:
- Ticket ID: #${ticketIdForEmail}
- Title: ${titleForEmail}
- Category: ${categoryForEmail || 'General'}
- Priority: ${priorityForEmail || 'medium'}
- Status: Open

Description:
${descriptionForEmail}

You will receive updates as your ticket is processed.

${ticketLinkLine()}Best regards,
${facilityName}`;

                    await sendLocalMail(user.email, `Ticket #${ticketIdForEmail} Created: ${titleForEmail}`, userEmailBody);
                } catch (emailErr) {
                    console.error('[TICKET EMAIL] Error sending confirmation email to user:', emailErr);
                }

                // Get notification recipients from user_preferences
                const prefsRows = await emailConn.query('SELECT ticket_notification_user_ids FROM setup_user_preferences LIMIT 1');

                // Send email to staff members
                if (prefsRows.length > 0 && prefsRows[0].ticket_notification_user_ids) {
                    const notificationUserIds = prefsRows[0].ticket_notification_user_ids.split(',').filter(id => id);

                    if (notificationUserIds.length > 0) {
                        const staffRows = await emailConn.query(
                            `SELECT email, first_name, last_name FROM setup_users WHERE id IN (${notificationUserIds.map(() => '?').join(',')})`,
                            notificationUserIds
                        );

                        for (const staff of staffRows) {
                            try {
                                const staffEmailBody = `Hello ${staff.first_name} ${staff.last_name},

A new support ticket has been created and requires attention:

Ticket Details:
- Ticket ID: #${ticketIdForEmail}
- Title: ${titleForEmail}
- Category: ${categoryForEmail || 'General'}
- Priority: ${priorityForEmail || 'medium'}
- Submitted by: ${user.username} (${user.email})

Description:
${descriptionForEmail}

Please log in to the system to review and respond to this ticket.

${ticketLinkLine()}Best regards,
${facilityName}`;

                                await sendLocalMail(staff.email, `New Ticket #${ticketIdForEmail}: ${titleForEmail} [${priorityForEmail || 'medium'} priority]`, staffEmailBody);
                            } catch (emailErr) {
                                console.error(`[TICKET EMAIL] Error sending notification email to ${staff.email}:`, emailErr);
                            }
                        }
                    }
                }
            } catch (err) {
                console.error('[TICKET EMAIL] Error in async email sending:', err);
            } finally {
                if (emailConn) {
                    emailConn.release();
                }
            }
        });
    } catch (err) {
        console.error('Error creating ticket:', err);
        res.status(500).json({ error: 'Failed to create ticket' });
    } finally {
        if (conn) conn.release();
    }
});

// Update ticket status
router.put('/:id', authenticateToken, checkRole(TICKET_STAFF_ROLES), async (req, res) => {
    let conn;
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!status) {
            return res.status(400).json({ error: 'Status is required' });
        }

        conn = await pool.getConnection();

        // Get ticket details before updating
        const ticketRows = await conn.query(
            `SELECT t.*, u.username, u.email
             FROM core_tickets t
             JOIN setup_users u ON t.user_id = u.id
             WHERE t.id = ?`,
            [id]
        );

        if (ticketRows.length === 0) {
            return res.status(404).json({ error: 'Ticket not found' });
        }

        const ticket = ticketRows[0];

        // Update ticket status
        const query = `UPDATE core_tickets SET status = ?, updated_at = NOW() WHERE id = ?`;
        await conn.query(query, [status, id]);

        res.json({ success: true, message: 'Ticket status updated successfully' });

        // Send email asynchronously after response
        const ticketIdForEmail = id;
        const statusForEmail = status;
        const ticketForEmail = ticket;

        setImmediate(async () => {
            let emailConn;
            try {
                emailConn = await pool.getConnection();
                const facilityName = process.env.FACILITY_NAME || 'Facility Management';

                const emailBody = `Hello ${ticketForEmail.username},

Your support ticket status has been updated.

Ticket Details:
- Ticket ID: #${ticketIdForEmail}
- Title: ${ticketForEmail.title}
- New Status: ${statusForEmail}

${ticketLinkLine()}Best regards,
${facilityName}`;

                await sendLocalMail(ticketForEmail.email, `Ticket #${ticketIdForEmail} Status Updated: ${statusForEmail}`, emailBody);
            } catch (emailErr) {
                console.error('[TICKET STATUS EMAIL] Error sending status update email:', emailErr);
            } finally {
                if (emailConn) emailConn.release();
            }
        });
    } catch (err) {
        console.error('Error updating ticket:', err);
        res.status(500).json({ error: 'Failed to update ticket' });
    } finally {
        if (conn) conn.release();
    }
});

// Add response to ticket
router.post('/:id/response', authenticateToken, async (req, res) => {
    let conn;
    try {
        const { id } = req.params;
        const { response } = req.body;
        const userId = req.user.id;

        if (!response) {
            return res.status(400).json({ error: 'Response is required' });
        }

        conn = await pool.getConnection();

        // Get ticket details and user info
        const ticketRows = await conn.query(
            `SELECT t.*, u.username, u.email
             FROM core_tickets t
             JOIN setup_users u ON t.user_id = u.id
             WHERE t.id = ?`,
            [id]
        );

        if (ticketRows.length === 0) {
            return res.status(404).json({ error: 'Ticket not found' });
        }

        const ticket = ticketRows[0];

        if (!isTicketStaff(req) && ticket.user_id !== userId) {
            return res.status(403).json({ error: 'You do not have permission to respond to this ticket' });
        }

        // Insert response
        const query = `
            INSERT INTO core_ticket_responses (ticket_id, user_id, response, created_at)
            VALUES (?, ?, ?, NOW())
        `;

        await conn.query(query, [id, userId, response]);

        res.json({ success: true, message: 'Response added successfully' });

        // Send email asynchronously after response
        const ticketIdForEmail = id;
        const responseForEmail = response;
        const ticketForEmail = ticket;
        const responderIdForEmail = userId;

        setImmediate(async () => {
            let emailConn;
            try {
                emailConn = await pool.getConnection();
                const facilityName = process.env.FACILITY_NAME || 'Facility Management';

                // Get responder details
                const responderRows = await emailConn.query(
                    'SELECT username, first_name, last_name FROM setup_users WHERE id = ?',
                    [responderIdForEmail]
                );
                const responder = responderRows[0];

                const emailBody = `Hello ${ticketForEmail.username},

A new response has been added to your support ticket by ${responder.first_name} ${responder.last_name} (${responder.username}).

Ticket Details:
- Ticket ID: #${ticketIdForEmail}
- Title: ${ticketForEmail.title}

Response:
${responseForEmail}

Please log in to the system to view the full conversation.

${ticketLinkLine()}Best regards,
${facilityName}`;

                await sendLocalMail(ticketForEmail.email, `New Response on Ticket #${ticketIdForEmail}: ${ticketForEmail.title}`, emailBody);
            } catch (emailErr) {
                console.error('[TICKET RESPONSE EMAIL] Error sending response notification email:', emailErr);
            } finally {
                if (emailConn) emailConn.release();
            }
        });
    } catch (err) {
        console.error('Error adding response:', err);
        res.status(500).json({ error: 'Failed to add response' });
    } finally {
        if (conn) conn.release();
    }
});

// Get ticket notification users for assignment dropdown
router.get('/notification-users', authenticateToken, checkRole(TICKET_STAFF_ROLES), async (req, res) => {
    let conn;
    try {
        conn = await pool.getConnection();

        // Get notification recipients from user_preferences
        const prefsRows = await conn.query('SELECT ticket_notification_user_ids FROM setup_user_preferences LIMIT 1');

        if (prefsRows.length > 0 && prefsRows[0].ticket_notification_user_ids) {
            const notificationUserIds = prefsRows[0].ticket_notification_user_ids.split(',').filter(id => id);

            if (notificationUserIds.length > 0) {
                const users = await conn.query(
                    `SELECT id, username, first_name, last_name, email FROM setup_users WHERE id IN (${notificationUserIds.map(() => '?').join(',')})`,
                    notificationUserIds
                );
                res.json(users);
            } else {
                res.json([]);
            }
        } else {
            res.json([]);
        }
    } catch (err) {
        console.error('Error fetching notification users:', err);
        res.status(500).json({ error: 'Failed to fetch notification users' });
    } finally {
        if (conn) conn.release();
    }
});

// Assign ticket to user
router.put('/:id/assign', authenticateToken, checkRole(TICKET_STAFF_ROLES), async (req, res) => {
    let conn;
    try {
        const { id } = req.params;
        const { assigned_to_id } = req.body;

        conn = await pool.getConnection();

        // Get ticket details before updating
        const ticketRows = await conn.query(
            `SELECT t.*, u.username, u.email, u.first_name, u.last_name
             FROM core_tickets t
             JOIN setup_users u ON t.user_id = u.id
             WHERE t.id = ?`,
            [id]
        );

        if (ticketRows.length === 0) {
            return res.status(404).json({ error: 'Ticket not found' });
        }

        const ticket = ticketRows[0];

        // Get assigned user details if assigning
        let assignedUser = null;
        if (assigned_to_id) {
            const assignedRows = await conn.query(
                'SELECT username, email, first_name, last_name FROM setup_users WHERE id = ?',
                [assigned_to_id]
            );
            assignedUser = assignedRows[0];
        }

        // Update ticket assignment
        await conn.query('UPDATE core_tickets SET assigned_to_id = ?, updated_at = NOW() WHERE id = ?', [assigned_to_id || null, id]);

        res.json({ success: true, message: 'Ticket assignment updated successfully' });

        // Send email asynchronously
        const ticketIdForEmail = id;
        const assignedUserForEmail = assignedUser;
        const ticketForEmail = ticket;

        setImmediate(async () => {
            let emailConn;
            try {
                emailConn = await pool.getConnection();

                const facilityName = process.env.FACILITY_NAME || 'Facility Management';

                // Send email to ticket creator
                const userEmailBody = `Hello ${ticketForEmail.first_name} ${ticketForEmail.last_name},

Your support ticket has been ${assignedUserForEmail ? 'assigned to ' + assignedUserForEmail.first_name + ' ' + assignedUserForEmail.last_name : 'unassigned'}.

Ticket Details:
- Ticket ID: #${ticketIdForEmail}
- Title: ${ticketForEmail.title}
- ${assignedUserForEmail ? 'Assigned to: ' + assignedUserForEmail.username + ' (' + assignedUserForEmail.email + ')' : 'Status: Unassigned'}

${ticketLinkLine()}Best regards,
${facilityName}`;

                await sendLocalMail(ticketForEmail.email, `Ticket #${ticketIdForEmail} Assignment Update`, userEmailBody);

                // Send email to assigned user if assigning
                if (assignedUserForEmail) {
                    const assignedEmailBody = `Hello ${assignedUserForEmail.first_name} ${assignedUserForEmail.last_name},

A support ticket has been assigned to you:

Ticket Details:
- Ticket ID: #${ticketIdForEmail}
- Title: ${ticketForEmail.title}
- Category: ${ticketForEmail.category}
- Priority: ${ticketForEmail.priority}
- Status: ${ticketForEmail.status}
- Submitted by: ${ticketForEmail.username} (${ticketForEmail.email})

Description:
${ticketForEmail.description}

Please log in to the system to review and respond to this ticket.

${ticketLinkLine()}Best regards,
${facilityName}`;

                    await sendLocalMail(assignedUserForEmail.email, `Ticket #${ticketIdForEmail} Assigned to You`, assignedEmailBody);
                }

            } catch (err) {
                console.error('[TICKET ASSIGN EMAIL] Error sending emails:', err);
            } finally {
                if (emailConn) emailConn.release();
            }
        });
    } catch (err) {
        console.error('Error assigning ticket:', err);
        res.status(500).json({ error: 'Failed to assign ticket' });
    } finally {
        if (conn) conn.release();
    }
});

// Delete ticket
router.delete('/:id', authenticateToken, checkRole(TICKET_STAFF_ROLES), async (req, res) => {
    let conn;
    try {
        const { id } = req.params;

        conn = await pool.getConnection();

        // Check if ticket exists
        const ticketRows = await conn.query('SELECT id FROM core_tickets WHERE id = ?', [id]);
        if (ticketRows.length === 0) {
            return res.status(404).json({ error: 'Ticket not found' });
        }

        // Delete ticket responses first (foreign key constraint)
        await conn.query('DELETE FROM core_ticket_responses WHERE ticket_id = ?', [id]);

        // Delete the ticket
        await conn.query('DELETE FROM core_tickets WHERE id = ?', [id]);

        res.json({ success: true, message: 'Ticket deleted successfully' });
    } catch (err) {
        console.error('Error deleting ticket:', err);
        res.status(500).json({ error: 'Failed to delete ticket' });
    } finally {
        if (conn) conn.release();
    }
});

module.exports = router;
