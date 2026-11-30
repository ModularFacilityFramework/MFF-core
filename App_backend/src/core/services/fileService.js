const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { encryptBuffer, decryptBuffer } = require('./cryptoService');
require('dotenv').config();

// Environment variable configuration
const UPLOAD_DIR_NAME = process.env.UPLOAD_DIR_NAME || 'uploads';
// Public, unauthenticated directory for branding assets (favicon, login logo, faculty logo) —
// served statically, separate from the private/authenticated uploads directory above.
const PUBLIC_UPLOAD_DIR_NAME = process.env.PUBLIC_UPLOAD_DIR_NAME || 'public-uploads';

// Files are held in memory just long enough to be encrypted and written to disk by the
// route handler (see fileRoutes.js) — plaintext is never written to disk. Suitable at the
// 50MB limit below; a genuinely large-file use case would need a streaming cipher instead.
const storage = multer.memoryStorage();

// Configure multer with storage options
const upload = multer({
    storage: storage,
    limits: {
        fileSize: 50 * 1024 * 1024 // 50MB limit
    },
    fileFilter: (req, file, cb) => {
        // Whitelist common safe types (extend via env if needed)
        const allowed = [
            'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml',
            'image/x-icon', 'image/vnd.microsoft.icon', // .ico - the favicon
            'application/pdf', 'text/plain'
        ];
        if (allowed.includes(file.mimetype)) return cb(null, true);
        return cb(new Error('Unsupported file type'));
    }
});

/**
 * Generate a unique on-disk filename for an upload, preserving its extension.
 * @param {string} originalname
 * @returns {string}
 */
const generateUniqueFilename = (originalname) => {
    const timestamp = Date.now();
    const randomString = Math.random().toString(36).substring(2);
    const fileExtension = path.extname(originalname);
    return `${timestamp}_${randomString}${fileExtension}`;
};

/**
 * Encrypt a buffer and write it to the private uploads directory under a unique filename.
 * @param {Buffer} buffer - Plaintext file contents
 * @param {string} originalname - Original filename, used only to preserve the extension
 * @returns {Promise<string>} The generated filename the encrypted file was saved under
 */
const saveEncryptedUpload = async (buffer, originalname) => {
    const filename = generateUniqueFilename(originalname);
    const encrypted = encryptBuffer(buffer);
    await fs.promises.writeFile(getFilePath(filename), encrypted);
    return filename;
};

/**
 * Read and decrypt a file from the private uploads directory.
 * @param {string} filename
 * @returns {Promise<Buffer>} Plaintext file contents
 */
const readEncryptedUpload = async (filename) => {
    const encrypted = await fs.promises.readFile(getFilePath(filename));
    return decryptBuffer(encrypted);
};

/**
 * Initialize the uploads directory
 * @returns {Promise<void>}
 */
const initializeUploadsDirectory = async () => {
    const uploadsDir = path.join(__dirname, '../../../', UPLOAD_DIR_NAME);
    try {
        await fs.promises.mkdir(uploadsDir, { recursive: true });
        console.log('Uploads directory created/verified:', uploadsDir);
    } catch (err) {
        console.error('Error creating uploads directory:', err);
        throw err;
    }
};

/**
 * Delete a file from the uploads directory
 * @param {string} filename - The name of the file to delete
 * @returns {Promise<void>}
 */
const deleteFile = async (filename) => {
    const filePath = getFilePath(filename);
    try {
        await fs.promises.unlink(filePath);
        console.log(`File deleted: ${filename}`);
    } catch (err) {
        console.error(`Error deleting file ${filename}:`, err);
        throw err;
    }
};

// A name that stays inside the folder it is joined to. It may come straight from a URL, where an encoded "/" arrives
// decoded ("..%2F.." is "../.."), so every path in the upload folders is built through this. No stored upload starts
// with a dot.
const isPlainFileName = (name) => typeof name === 'string' && name !== '' && !name.startsWith('.')
    && !name.includes('/') && !name.includes('\0') && name === path.basename(name);

const insideFolder = (folder, name) => {
    if (!isPlainFileName(name)) {
        throw Object.assign(new Error('Not a plain file name'), { code: 'NOT_A_PLAIN_FILE_NAME' });
    }
    return path.join(folder, name);
};

/**
 * Get the full path to a file in the uploads directory
 * @param {string} filename - The name of the file: a plain name, never a path (anything else throws)
 * @returns {string} - The full path to the file
 */
const getFilePath = (filename) => insideFolder(path.join(__dirname, '../../../', UPLOAD_DIR_NAME), filename);

// A file somebody uploaded is data, never a page of MFF. "sandbox" gives it an empty origin of its own and runs no
// script in it, so an SVG opened as a page cannot read the sign-in. A picture shown by <img> is not affected.
const setUploadedFileHeaders = (res) => {
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('X-Content-Type-Options', 'nosniff');
};

/**
 * Full path to the public (unauthenticated) uploads directory.
 * @returns {string}
 */
const getPublicUploadsDir = () => path.join(__dirname, '../../../', PUBLIC_UPLOAD_DIR_NAME);

/**
 * Initialize the public uploads directory
 * @returns {Promise<void>}
 */
const initializePublicUploadsDirectory = async () => {
    const publicDir = getPublicUploadsDir();
    try {
        await fs.promises.mkdir(publicDir, { recursive: true });
        console.log('Public uploads directory created/verified:', publicDir);
    } catch (err) {
        console.error('Error creating public uploads directory:', err);
        throw err;
    }
};

/**
 * Decrypt a file already in the private uploads directory and write the plaintext into
 * the public uploads directory, so it can be served without authentication (branding
 * assets only). The public copy is intentionally NOT encrypted — it's meant to be
 * publicly readable, and express.static serves raw bytes with no decryption step.
 * @param {string} filename - The name of the file, as stored in the private uploads directory
 * @returns {Promise<void>}
 */
const copyToPublicUploads = async (filename) => {
    const plaintext = await readEncryptedUpload(filename);
    const dest = insideFolder(getPublicUploadsDir(), filename);
    await fs.promises.writeFile(dest, plaintext);
};

/**
 * Remove a file from the public uploads directory (e.g. when unset or replaced).
 * @param {string} filename
 * @returns {Promise<void>}
 */
const deleteFromPublicUploads = async (filename) => {
    const dest = insideFolder(getPublicUploadsDir(), filename);
    try {
        await fs.promises.unlink(dest);
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
};

module.exports = {
    upload,
    initializeUploadsDirectory,
    deleteFile,
    getFilePath,
    setUploadedFileHeaders,
    saveEncryptedUpload,
    readEncryptedUpload,
    PUBLIC_UPLOAD_DIR_NAME,
    getPublicUploadsDir,
    initializePublicUploadsDirectory,
    copyToPublicUploads,
    deleteFromPublicUploads
};