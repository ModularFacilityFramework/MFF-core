const crypto = require('crypto');
const assert = require('assert');

// Symmetric encryption using AES-256-GCM
// DATA_ENCRYPTION_KEY must be exactly 32 bytes, base64 or hex encoded
const RAW_KEY = process.env.DATA_ENCRYPTION_KEY || '';

function deriveKey() {
  if (!RAW_KEY) throw new Error('DATA_ENCRYPTION_KEY is not set');
  const b64 = Buffer.from(RAW_KEY, 'base64');
  if (b64.length === 32) return b64;
  const hex = Buffer.from(RAW_KEY, 'hex');
  if (hex.length === 32) return hex;
  throw new Error('DATA_ENCRYPTION_KEY must be a 32-byte key, base64 or hex encoded');
}

const KEY = deriveKey();

function encrypt(plaintext) {
  if (plaintext === null || plaintext === undefined) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const enc = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: enc: base64(iv||tag||ciphertext)
  const packed = Buffer.concat([iv, tag, enc]).toString('base64');
  return `enc:${packed}`;
}

function decrypt(packed) {
  if (!packed) return null;
  const raw = packed.startsWith('enc:') ? packed.slice(4) : packed;
  const buf = Buffer.from(raw, 'base64');
  assert(buf.length > 28, 'Invalid encrypted payload');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
  return dec.toString('utf8');
}

function isEncrypted(value){ return typeof value === 'string' && value.startsWith('enc:'); }
function safeDecrypt(value){ try{ return isEncrypted(value) ? decrypt(value) : value; } catch(_){ return null; } }

// Binary variants for encrypting file contents at rest. Unlike encrypt()/decrypt() above,
// these never go through base64/utf8 text encoding, so arbitrary binary data round-trips
// correctly. Format: raw bytes of iv(12) || tag(16) || ciphertext.
function encryptBuffer(buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]);
}

function decryptBuffer(buffer) {
  assert(buffer.length > 28, 'Invalid encrypted file payload');
  const iv = buffer.subarray(0, 12);
  const tag = buffer.subarray(12, 28);
  const enc = buffer.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]);
}

module.exports = { encrypt, decrypt, isEncrypted, safeDecrypt, encryptBuffer, decryptBuffer };
