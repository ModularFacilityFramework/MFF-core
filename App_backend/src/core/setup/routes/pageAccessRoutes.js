const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../../middleware/auth');
const pool = require('../../config/database');

// Get all pages with their access configuration
router.get('/', authenticateToken, async (req, res) => {
    try {
        const conn = await pool.getConnection();

        const pages = await conn.query(`
            SELECT id, page_key, page_name, parent_key, page_order, allowed_roles, is_enabled
            FROM setup_page_access
            ORDER BY page_order ASC, page_name ASC
        `);

        conn.release();

        res.json({ success: true, pages: pages || [] });
    } catch (err) {
        console.error('Error fetching page access:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch page access configuration', error: err.message });
    }
});

// Get pages accessible by current user
router.get('/my-pages', authenticateToken, async (req, res) => {
    try {
        const conn = await pool.getConnection();

        const pages = await conn.query(`
            SELECT id, page_key, page_name, parent_key, page_order, is_enabled
            FROM setup_page_access
            WHERE is_enabled = 1
            ORDER BY page_order ASC, page_name ASC
        `);

        conn.release();

        // Filter pages based on user roles
        const userRoles = req.user.roles || [];
        const roleNames = userRoles.map(r => typeof r === 'string' ? r : r.role).filter(Boolean);

        // Developer sees everything
        if (roleNames.includes('developer')) {
            return res.json({ success: true, pages: pages || [] });
        }

        // Filter pages by allowed roles
        const accessiblePages = pages.filter(page => {
            // If allowed_roles is NULL, everyone can access
            if (!page.allowed_roles) return true;

            // Check if user has any of the allowed roles
            const allowedRoles = page.allowed_roles.split(',').map(r => r.trim());
            return roleNames.some(role => allowedRoles.includes(role));
        });

        res.json({ success: true, pages: accessiblePages });
    } catch (err) {
        console.error('Error fetching accessible pages:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch accessible pages', error: err.message });
    }
});

// Check if user can access a specific page
router.get('/check/:pageKey', authenticateToken, async (req, res) => {
    try {
        const { pageKey } = req.params;
        const conn = await pool.getConnection();

        const pages = await conn.query(`
            SELECT id, page_key, allowed_roles, is_enabled
            FROM setup_page_access
            WHERE page_key = ? AND is_enabled = 1
            LIMIT 1
        `, [pageKey]);

        conn.release();

        if (pages.length === 0) {
            // Page not found, allow by default
            return res.json({ success: true, canAccess: true });
        }

        const page = pages[0];
        const userRoles = req.user.roles || [];
        const roleNames = userRoles.map(r => typeof r === 'string' ? r : r.role).filter(Boolean);

        // Developer sees everything
        if (roleNames.includes('developer')) {
            return res.json({ success: true, canAccess: true });
        }

        // If allowed_roles is NULL, everyone can access
        if (!page.allowed_roles) {
            return res.json({ success: true, canAccess: true });
        }

        // Check if user has any of the allowed roles
        const allowedRoles = page.allowed_roles.split(',').map(r => r.trim());
        const canAccess = roleNames.some(role => allowedRoles.includes(role));

        res.json({ success: true, canAccess });
    } catch (err) {
        console.error('Error checking page access:', err);
        res.status(500).json({ success: false, message: 'Failed to check page access', error: err.message });
    }
});

// Update page access configuration (admin only)
router.patch('/:id', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { allowed_roles, is_enabled } = req.body;

        // Check if user has permission to update page access
        const userRoles = req.user.roles || [];
        const roleNames = userRoles.map(r => typeof r === 'string' ? r : r.role).filter(Boolean);

        if (!roleNames.includes('developer') && !roleNames.includes('administrator') && !roleNames.includes('facility_manager')) {
            return res.status(403).json({ success: false, message: 'You do not have permission to update page access' });
        }

        const conn = await pool.getConnection();

        const updates = [];
        const values = [];

        if (allowed_roles !== undefined) {
            updates.push('allowed_roles = ?');
            values.push(allowed_roles || null);
        }

        if (is_enabled !== undefined) {
            updates.push('is_enabled = ?');
            values.push(is_enabled ? 1 : 0);
        }

        if (updates.length === 0) {
            conn.release();
            return res.status(400).json({ success: false, message: 'No valid fields to update' });
        }

        values.push(id);

        await conn.query(
            `UPDATE setup_page_access SET ${updates.join(', ')} WHERE id = ?`,
            values
        );

        conn.release();

        res.json({ success: true, message: 'Page access updated successfully' });
    } catch (err) {
        console.error('Error updating page access:', err);
        res.status(500).json({ success: false, message: 'Failed to update page access', error: err.message });
    }
});

module.exports = router;
