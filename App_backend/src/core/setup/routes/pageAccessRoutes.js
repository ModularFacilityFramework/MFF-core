const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../../middleware/auth');
const pool = require('../../config/database');
const moduleAccessService = require('../../services/moduleAccessService');
const { FIXED_ACCESS_MESSAGE } = require('../../services/fixedRoles');

// A core page: developer/administrator always; anyone else only while it is enabled, and then by its role list
// (none = everyone).
const roleNamesOf = (user) => (user.roles || []).map((r) => (typeof r === 'string' ? r : r.role)).filter(Boolean);
const splitRoles = (text) => String(text || '').split(',').map((r) => r.trim()).filter(Boolean);
const mayOpen = (page, roleNames) => {
    if (roleNames.some((r) => moduleAccessService.getLockedRoles().includes(r))) return true;
    if (!page.is_enabled) return false;
    const allowed = splitRoles(page.allowed_roles);
    return allowed.length === 0 || roleNames.some((r) => allowed.includes(r));
};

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
            SELECT id, page_key, page_name, parent_key, page_order, allowed_roles, is_enabled
            FROM setup_page_access
            ORDER BY page_order ASC, page_name ASC
        `);

        conn.release();

        const roleNames = roleNamesOf(req.user);
        res.json({ success: true, pages: (pages || []).filter((page) => mayOpen(page, roleNames)) });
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
            WHERE page_key = ?
            LIMIT 1
        `, [pageKey]);

        conn.release();

        // A page with no row is open
        res.json({ success: true, canAccess: pages.length === 0 || mayOpen(pages[0], roleNamesOf(req.user)) });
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
        const grantedNames = splitRoles(page.allowed_roles);
        // A list that names only the fixed roles closes the page to everyone else: the editor shows it as not enabled,
        // so that saving it unchanged keeps it that way.
        const fixedOnly = grantedNames.length > 0 && grantedNames.every((n) => lockedRoles.includes(n));
        const roles = allRoles.filter(r => grantedNames.includes(r.name) && !lockedRoles.includes(r.name));

        res.json({
            success: true,
            pageKey: page.page_key,
            pageName: page.page_name,
            isEnabled: !!page.is_enabled && !fixedOnly,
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

        if (allowed_roles !== undefined && allowed_roles !== null) {
            if (typeof allowed_roles !== 'string') {
                return res.status(400).json({ success: false, message: 'allowed_roles must be a comma-separated list of roles' });
            }
            const locked = moduleAccessService.getLockedRoles().map((r) => r.toLowerCase());
            if (splitRoles(allowed_roles).some((r) => locked.includes(r.toLowerCase()))) {
                return res.status(400).json({ success: false, message: FIXED_ACCESS_MESSAGE });
            }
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
