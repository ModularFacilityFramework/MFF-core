const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../../middleware/auth');
const pool = require('../../config/database');
const moduleAccessService = require('../../services/moduleAccessService');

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

        res.json({ success: true, pages: pages || [], lockedRoles: moduleAccessService.getLockedRoles() });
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

        // developer/administrator/SUPERUSER_ROLE see everything, same as module access
        if (roleNames.some(r => moduleAccessService.getLockedRoles().includes(r))) {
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

        // developer/administrator/SUPERUSER_ROLE see everything, same as module access
        if (roleNames.some(r => moduleAccessService.getLockedRoles().includes(r))) {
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

// Who is currently granted one Core page - same {roles, allRoles, lockedRoles} shape the
// module/module-page access editor already uses, so the frontend's AccessEditor can treat
// all three the same way (this one just has no groups/users - Core pages are roles only).
router.get('/:id/access', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        const conn = await pool.getConnection();
        const rows = await conn.query(
            'SELECT id, page_key, page_name, allowed_roles, is_enabled FROM setup_page_access WHERE id = ?',
            [id]
        );
        conn.release();

        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Page not found' });
        }
        const page = rows[0];
        const allRoles = await moduleAccessService.listRoles();
        const lockedRoles = moduleAccessService.getLockedRoles();
        const grantedNames = (page.allowed_roles || '').split(',').map(s => s.trim()).filter(Boolean);
        const roles = allRoles.filter(r => grantedNames.includes(r.name) && !lockedRoles.includes(r.name));

        res.json({
            success: true,
            pageKey: page.page_key,
            pageName: page.page_name,
            isEnabled: !!page.is_enabled,
            roles,
            allRoles,
            lockedRoles
        });
    } catch (err) {
        console.error('Error reading page access:', err);
        res.status(500).json({ success: false, message: `Could not read page access (${err.message})` });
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
