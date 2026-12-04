const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const { authenticateToken, authenticateTokenFromHeaderOrQuery } = require('../middleware/auth');
const { upload, deleteFile, getFilePath, setUploadedFileHeaders, saveEncryptedUpload, readEncryptedUpload } = require('../services/fileService');
const config = require('../config/app');
const pool = require('../config/database');
const cache = require('../services/cache');
const { getAllRoles } = require('../services/rolesService');
const { isShownByActiveAnnouncement } = require('../services/announcementFiles');

// Upload handler used by both POST /upload and POST /
async function handleUpload(req, res) {
    if (!req.file) {
        return res.status(400).json({
            success: false,
            message: 'No file uploaded'
        });
    }

    const { file_category, description } = req.body;

    try {
        // Encrypt and write to disk before touching the database
        const filename = await saveEncryptedUpload(req.file.buffer, req.file.originalname);

        // Save file metadata to database
        const conn = await pool.getConnection();
        const result = await conn.query(
            `INSERT INTO core_file_uploads (
                file_name, original_name, file_path, file_type, file_size,
                file_category, description, uploaded_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                filename,
                req.file.originalname,
                getFilePath(filename),
                req.file.mimetype,
                req.file.size,
                file_category || 'document',
                description || null,
                req.user.id
            ]
        );

        // Auto-assign uploader's roles to the file
        try {
            const userRoles = req.user.roles || [];
            if (userRoles.length > 0) {
                for (const roleObj of userRoles) {
                    const roleName = roleObj.role || roleObj;
                    await conn.query(
                        'INSERT IGNORE INTO core_file_roles (file_id, role) VALUES (?, ?)',
                        [result.insertId, roleName]
                    );
                }
            }
        } catch (roleErr) {
            console.error('Error auto-assigning roles to file:', roleErr);
            // Don't fail the upload if role assignment fails
        }

        conn.release();

        // Invalidate files cache
        try { cache.del('files:all:default'); } catch (_) {}

        res.json({
            success: true,
            fileId: result.insertId,
            file: {
                id: result.insertId,
                filename: filename,
                originalName: req.file.originalname,
                mimetype: req.file.mimetype,
                size: req.file.size,
                url: `${config.apiBasePath}/files/${filename}`
            }
        });
    } catch (err) {
        console.error('File upload error:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to process file upload',
            error: err.message
        });
    }
}

// POST /upload - Upload a file (canonical and only supported endpoint)
router.post('/upload', authenticateToken, upload.single('file'), handleUpload);

// GET /files - Get list of files with optional pagination, sorting, filtering
router.get('/', authenticateToken, async (req, res) => {
    const page = parseInt(req.query.page, 10) || null;
    const limit = parseInt(req.query.limit, 10) || 25;
    const offset = page ? (page - 1) * limit : 0;
    const sortBy = (req.query.sortBy || 'upload_timestamp').toLowerCase();
    const sortDir = (req.query.sortDir || 'desc').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const search = (req.query.search || '').trim();

    // Cache only for the default unpaginated list without filters (rarely used in UI)
    const cacheKey = !page && !search && sortBy === 'upload_timestamp' && sortDir === 'DESC' ? 'files:all:default' : null;
    if (cacheKey) {
        const cached = cache.get(cacheKey);
        if (cached) return res.json(cached);
    }

    // Whitelist columns for ORDER BY. core_file_uploads has no created_at column
    // (it's upload_timestamp) - don't add it here even though it's a natural-looking
    // name, or an explicit ?sortBy=created_at request will hit the same bad-column error.
    const sortable = new Set(['id','file_name','original_name','file_type','file_size','uploaded_by','upload_timestamp']);
    const orderColumn = sortable.has(sortBy) ? sortBy : 'upload_timestamp';

    try {
        const conn = await pool.getConnection();

        // Build WHERE
        const whereClauses = [];
        const params = [];
        if (search) {
            whereClauses.push(`(f.original_name LIKE ? OR f.file_name LIKE ? OR u.username LIKE ?)`);
            const q = `%${search}%`;
            params.push(q, q, q);
        }
        const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

        // If paginated, count total
        let total = null;
        if (page) {
            const totalRows = await conn.query(`SELECT COUNT(*) as cnt FROM core_file_uploads f JOIN setup_users u ON f.uploaded_by = u.id ${whereSql}`, params);
            total = Number(totalRows[0].cnt);
        }

        const filesSql = `
            SELECT f.id, f.file_name, f.original_name, f.file_type, f.file_size,
                   f.file_category, f.description, f.uploaded_by, f.upload_timestamp,
                   u.username as uploader_name, u.first_name, u.last_name
            FROM core_file_uploads f
            JOIN setup_users u ON f.uploaded_by = u.id
            ${whereSql}
            ORDER BY f.${orderColumn} ${sortDir}
            ${page ? 'LIMIT ? OFFSET ?' : ''}
        `;
        const filesParams = page ? [...params, limit, offset] : params;
        const files = await conn.query(filesSql, filesParams);

        // Get roles for all files
        const fileIds = files.map(f => f.id);
        let rolesByFile = {};
        if (fileIds.length > 0) {
            const placeholders = fileIds.map(() => '?').join(',');
            const roleRows = await conn.query(
                `SELECT file_id, role FROM core_file_roles WHERE file_id IN (${placeholders})`,
                fileIds
            );
            rolesByFile = roleRows.reduce((acc, r) => {
                if (!acc[r.file_id]) acc[r.file_id] = [];
                acc[r.file_id].push(r.role);
                return acc;
            }, {});
        }

        conn.release();

        // Add URL and roles to each file
        const filesWithUrls = files.map(file => ({
            ...file,
            url: `${config.apiBasePath}/files/${file.file_name}`,
            roles: rolesByFile[file.id] || []
        }));

        if (page) {
            const payload = { success: true, items: filesWithUrls, total, page, pages: Math.ceil(total / limit) || 1, limit };
            return res.json(payload);
        }

        // Legacy/compat: return array directly as some clients expect array response
        const payload = filesWithUrls;
        if (cacheKey) cache.set(cacheKey, payload, 30_000);
        res.json(payload);
    } catch (err) {
        console.error('Error fetching files:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch files',
            error: err.message
        });
    }
});

// GET /available-roles - Get all available roles in the system (MUST be before /:filename route)
router.get('/available-roles', authenticateToken, async (req, res) => {
    try {
        const roles = await getAllRoles(pool);
        res.json({ success: true, roles });
    } catch (err) {
        console.error('Error fetching available roles:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch available roles',
            error: err.message
        });
    }
});

// GET /files/:filename - Download/serve a file
// Access requires: file owner, an admin/developer role, or a role shared with the file's assigned roles (file_roles);
// the picture and the attachments of an active announcement are for every signed-in user.
// If the file has no file_uploads record (legacy/orphaned), access is allowed to any authenticated user since no
// ownership/role data exists to check against.
router.get('/:filename', authenticateTokenFromHeaderOrQuery, async (req, res) => {
    const filename = req.params.filename;
    setUploadedFileHeaders(res);

    try {
        // Check if file exists on disk (getFilePath throws for anything but a plain file name)
        let filePath;
        try {
            filePath = getFilePath(filename);
            await fs.access(filePath);
        } catch (err) {
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        // Attempt to fetch metadata + access-control data from the current schema (file_uploads)
        let meta = null;
        try {
            const conn = await pool.getConnection();
            try {
                const rows = await conn.query(
                    'SELECT id, original_name, file_type, uploaded_by FROM core_file_uploads WHERE file_name = ? LIMIT 1',
                    [filename]
                );
                if (rows && rows.length) {
                    const fileRoleRows = await conn.query('SELECT role FROM core_file_roles WHERE file_id = ?', [rows[0].id]);
                    meta = {
                        id: rows[0].id,
                        originalName: rows[0].original_name,
                        mimeType: rows[0].file_type,
                        uploadedBy: rows[0].uploaded_by,
                        roles: fileRoleRows.map(r => r.role)
                    };
                }
            } finally {
                conn.release();
            }
        } catch (e) {
            // This answer says who may have the file, so without it nothing is served.
            console.error(`Could not check who may download ${filename}:`, e.message);
            return res.status(503).json({ success: false, message: 'Your access to this file could not be checked. Try again shortly.' });
        }

        // Backward-compatibility: try legacy table/columns if no meta found (no ownership/role data available)
        if (!meta) {
            try {
                const conn = await pool.getConnection();
                try {
                    const rows = await conn.query(
                        'SELECT original_filename, mimetype FROM files WHERE filename = ? LIMIT 1',
                        [filename]
                    );
                    if (rows && rows.length) {
                        meta = { originalName: rows[0].original_filename, mimeType: rows[0].mimetype };
                    }
                } finally {
                    conn.release();
                }
            } catch (e) {
                // swallow
            }
        }

        // Only files uploaded through the current file_uploads flow are encrypted at rest
        // (saveEncryptedUpload); anything found only via the legacy 'files' table, or with
        // no DB record at all, predates that and is served as plain bytes from disk.
        const isEncryptedUpload = !!(meta && meta.uploadedBy !== undefined);

        // Enforce access when we have file_uploads ownership/role data
        if (isEncryptedUpload) {
            const userRoles = req.user.roles || [];
            const isAdmin = userRoles.some(role => ['administrator', 'developer'].includes(role));
            const isOwner = meta.uploadedBy === req.user.id;
            const sharesRole = meta.roles.length > 0 && userRoles.some(role => meta.roles.includes(role));
            if (!isAdmin && !isOwner && !sharesRole && !(await isShownByActiveAnnouncement(pool, meta.id))) {
                return res.status(403).json({ success: false, message: 'You do not have permission to access this file' });
            }
        }

        // Infer sensible defaults if metadata is missing
        const path = require('path');
        const ext = path.extname(filename).toLowerCase();
        const defaultMime = (
            ext === '.png' ? 'image/png' :
            ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' :
            ext === '.gif' ? 'image/gif' :
            ext === '.svg' ? 'image/svg+xml' :
            'application/octet-stream'
        );
        const mimeType = (meta && meta.mimeType) || defaultMime;
        const downloadName = (meta && meta.originalName) || filename;

        // Prefer inline display for images; attachment otherwise
        const isImage = mimeType.startsWith('image/');
        res.setHeader('Content-Type', mimeType);
        res.setHeader(
            'Content-Disposition',
            `${isImage ? 'inline' : 'attachment'}; filename="${downloadName}"`
        );

        if (isEncryptedUpload) {
            const plaintext = await readEncryptedUpload(filename);
            return res.send(plaintext);
        }
        return res.sendFile(filePath);
    } catch (err) {
        console.error(`Error downloading file ${filename}:`, err);
        return res.status(500).json({ success: false, message: 'Failed to download file', error: err.message });
    }
});

// PATCH /files/:id - Update file metadata (category, description)
router.patch('/:id', authenticateToken, async (req, res) => {
    const fileId = parseInt(req.params.id);
    const { file_category, description } = req.body;

    try {
        const conn = await pool.getConnection();

        // Get current file info to verify ownership or admin rights
        const files = await conn.query(
            'SELECT uploaded_by FROM core_file_uploads WHERE id = ?',
            [fileId]
        );

        if (files.length === 0) {
            conn.release();
            return res.status(404).json({
                success: false,
                message: 'File not found'
            });
        }

        // Check if user is admin or file owner
        const userRoles = req.user.roles || [];
        const isAdmin = userRoles.some(role => ['administrator', 'developer'].includes(role));
        const isOwner = files[0].uploaded_by === req.user.id;

        if (!isAdmin && !isOwner) {
            conn.release();
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to edit this file'
            });
        }

        // Build update query dynamically based on provided fields
        const updates = [];
        const params = [];

        if (file_category !== undefined) {
            updates.push('file_category = ?');
            params.push(file_category);
        }

        if (description !== undefined) {
            updates.push('description = ?');
            params.push(description);
        }

        if (updates.length === 0) {
            conn.release();
            return res.status(400).json({
                success: false,
                message: 'No fields to update'
            });
        }

        // Add file ID to params
        params.push(fileId);

        // Update file metadata
        await conn.query(
            `UPDATE core_file_uploads SET ${updates.join(', ')} WHERE id = ?`,
            params
        );

        // Fetch updated file
        const updatedFile = await conn.query(
            `SELECT f.*, u.username as uploader_name, u.first_name, u.last_name
             FROM core_file_uploads f
             JOIN setup_users u ON f.uploaded_by = u.id
             WHERE f.id = ?`,
            [fileId]
        );

        conn.release();

        // Invalidate cache
        try { cache.del('files:all:default'); } catch (_) {}

        res.json({
            success: true,
            message: 'File updated successfully',
            file: {
                ...updatedFile[0],
                url: `${config.apiBasePath}/files/${updatedFile[0].file_name}`
            }
        });
    } catch (err) {
        console.error('Error updating file:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to update file',
            error: err.message
        });
    }
});

// DELETE /files/:id - Delete a file
router.delete('/:id', authenticateToken, async (req, res) => {
    const fileId = parseInt(req.params.id);

    try {
        const conn = await pool.getConnection();

        // Get file info
        const files = await conn.query(
            'SELECT file_name, uploaded_by FROM core_file_uploads WHERE id = ?',
            [fileId]
        );

        if (files.length === 0) {
            conn.release();
            return res.status(404).json({
                success: false,
                message: 'File not found'
            });
        }

        const userRoles = req.user.roles || [];
        const isAdmin = userRoles.some(role => ['administrator', 'developer'].includes(role));
        const isOwner = files[0].uploaded_by === req.user.id;

        if (!isAdmin && !isOwner) {
            conn.release();
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to delete this file'
            });
        }

        const filename = files[0].file_name;

        // Delete file from database
        await conn.query(
            'DELETE FROM core_file_uploads WHERE id = ?',
            [fileId]
        );

        conn.release();

        // Delete file from filesystem
        try {
            await deleteFile(filename);
        } catch (fsErr) {
            console.error(`Error deleting file ${filename} from filesystem:`, fsErr);
            // Continue even if file deletion fails
        }

        // Invalidate files cache
        try { cache.del('files:all:default'); } catch (_) {}

        res.json({
            success: true,
            message: 'File deleted successfully'
        });
    } catch (err) {
        console.error(`Error deleting file ${fileId}:`, err);
        res.status(500).json({
            success: false,
            message: 'Failed to delete file',
            error: err.message
        });
    }
});

// GET /files/:id/roles - Get roles for a specific file
router.get('/:id/roles', authenticateToken, async (req, res) => {
    const fileId = parseInt(req.params.id);

    try {
        const conn = await pool.getConnection();

        // Check if file exists
        const files = await conn.query('SELECT id, uploaded_by FROM core_file_uploads WHERE id = ?', [fileId]);
        if (files.length === 0) {
            conn.release();
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        const userRoles = req.user.roles || [];
        const isAdmin = userRoles.some(role => ['administrator', 'developer'].includes(role));
        const isOwner = files[0].uploaded_by === req.user.id;

        if (!isAdmin && !isOwner) {
            conn.release();
            return res.status(403).json({ success: false, message: 'You do not have permission to view roles for this file' });
        }

        // Get roles for this file
        const roles = await conn.query('SELECT role FROM core_file_roles WHERE file_id = ?', [fileId]);
        conn.release();

        res.json({
            success: true,
            roles: roles.map(r => r.role)
        });
    } catch (err) {
        console.error('Error fetching file roles:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch file roles',
            error: err.message
        });
    }
});

// POST /files/:id/roles - Add role(s) to a file
router.post('/:id/roles', authenticateToken, async (req, res) => {
    const fileId = parseInt(req.params.id);
    const { roles } = req.body; // expect array of role strings

    if (!Array.isArray(roles) || roles.length === 0) {
        return res.status(400).json({
            success: false,
            message: 'roles must be a non-empty array'
        });
    }

    try {
        const conn = await pool.getConnection();

        // Check if file exists and user has permission
        const files = await conn.query('SELECT uploaded_by FROM core_file_uploads WHERE id = ?', [fileId]);
        if (files.length === 0) {
            conn.release();
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        // Check if user is admin or file owner
        const userRoles = req.user.roles || [];
        const isAdmin = userRoles.some(role => ['administrator', 'developer'].includes(role));
        const isOwner = files[0].uploaded_by === req.user.id;

        if (!isAdmin && !isOwner) {
            conn.release();
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to manage roles for this file'
            });
        }

        // Insert roles (ignore duplicates)
        for (const role of roles) {
            try {
                await conn.query(
                    'INSERT IGNORE INTO core_file_roles (file_id, role) VALUES (?, ?)',
                    [fileId, role]
                );
            } catch (e) {
                console.error(`Error inserting role ${role} for file ${fileId}:`, e);
            }
        }

        // Get updated roles
        const updatedRoles = await conn.query('SELECT role FROM core_file_roles WHERE file_id = ?', [fileId]);
        conn.release();

        // Invalidate cache
        try { cache.del('files:all:default'); } catch (_) {}

        res.json({
            success: true,
            message: 'Roles added successfully',
            roles: updatedRoles.map(r => r.role)
        });
    } catch (err) {
        console.error('Error adding file roles:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to add file roles',
            error: err.message
        });
    }
});

// DELETE /files/:id/roles/:role - Remove a role from a file
router.delete('/:id/roles/:role', authenticateToken, async (req, res) => {
    const fileId = parseInt(req.params.id);
    const role = req.params.role;

    try {
        const conn = await pool.getConnection();

        // Check if file exists and user has permission
        const files = await conn.query('SELECT uploaded_by FROM core_file_uploads WHERE id = ?', [fileId]);
        if (files.length === 0) {
            conn.release();
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        // Check if user is admin or file owner
        const userRoles = req.user.roles || [];
        const isAdmin = userRoles.some(role => ['administrator', 'developer'].includes(role));
        const isOwner = files[0].uploaded_by === req.user.id;

        if (!isAdmin && !isOwner) {
            conn.release();
            return res.status(403).json({
                success: false,
                message: 'You do not have permission to manage roles for this file'
            });
        }

        // Delete the role
        await conn.query('DELETE FROM core_file_roles WHERE file_id = ? AND role = ?', [fileId, role]);

        // Get remaining roles
        const remainingRoles = await conn.query('SELECT role FROM core_file_roles WHERE file_id = ?', [fileId]);
        conn.release();

        // Invalidate cache
        try { cache.del('files:all:default'); } catch (_) {}

        res.json({
            success: true,
            message: 'Role removed successfully',
            roles: remainingRoles.map(r => r.role)
        });
    } catch (err) {
        console.error('Error removing file role:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to remove file role',
            error: err.message
        });
    }
});

module.exports = router;
