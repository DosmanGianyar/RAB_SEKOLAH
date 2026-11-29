const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SECRET_FILE_PATH = path.join(__dirname, '..', '.auth_secret');
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 32 * 1024 * 1024;
const DUMMY_SALT = Buffer.from('si-dd-sman1gianyar-dummy-salt-01', 'utf8');

const WEAK_PASSWORDS = new Set([
  'password',
  'password123',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty',
  'qwerty123',
  'admin123',
  'administrator',
  'sekolah123',
  'dosman123',
  'dosman2026',
  'sman1gianyar'
]);

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let cachedMasterKey = null;

function getMasterKey() {
  if (cachedMasterKey) return cachedMasterKey;

  const envHex = (process.env.AUTH_MASTER_KEY || '').trim();
  if (/^[a-f0-9]{64}$/i.test(envHex)) {
    cachedMasterKey = Buffer.from(envHex, 'hex');
    return cachedMasterKey;
  }

  try {
    if (fs.existsSync(SECRET_FILE_PATH)) {
      const fileHex = fs.readFileSync(SECRET_FILE_PATH, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(fileHex)) {
        cachedMasterKey = Buffer.from(fileHex, 'hex');
        return cachedMasterKey;
      }
    }
  } catch (err) {
    console.warn('[security] Gagal membaca .auth_secret, membuat kunci baru:', err.message);
  }

  const newKey = crypto.randomBytes(32);
  try {
    fs.writeFileSync(SECRET_FILE_PATH, newKey.toString('hex') + '\n', { mode: 0o600 });
  } catch (err) {
    console.warn('[security] Tidak dapat menyimpan .auth_secret ke disk:', err.message);
  }
  cachedMasterKey = newKey;
  return cachedMasterKey;
}

function encryptSecret(plaintext) {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptSecret(payload) {
  if (!payload || typeof payload !== 'string') return '';
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Format enkripsi rahasia TOTP tidak valid.');
  }
  const [, ivHex, tagHex, cipherHex] = parts;
  const key = getMasterKey();
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(cipherHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function hashPassword(plain) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(plain), salt, 64, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM
  });
  return `scrypt2$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function isHashedPassword(stored) {
  return typeof stored === 'string' && (stored.startsWith('scrypt2$') || stored.startsWith('scrypt$'));
}

function needsPasswordRehash(stored) {
  return typeof stored !== 'string' || !stored.startsWith(`scrypt2$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$`);
}

function verifyPassword(plain, stored) {
  if (!stored || typeof stored !== 'string') {
    verifyDummyPassword(plain);
    return false;
  }

  if (stored.startsWith('scrypt2$')) {
    const parts = stored.split('$');
    if (parts.length !== 6) return false;
    const N = Number(parts[1]) || SCRYPT_N;
    const r = Number(parts[2]) || SCRYPT_R;
    const p = Number(parts[3]) || SCRYPT_P;
    const salt = Buffer.from(parts[4], 'hex');
    const expected = Buffer.from(parts[5], 'hex');
    if (!salt.length || !expected.length) return false;
    const actual = crypto.scryptSync(String(plain), salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    if (!salt.length || !expected.length) return false;
    const actual = crypto.scryptSync(String(plain), salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  // Fallback plaintext lama
  const a = Buffer.from(String(plain));
  const b = Buffer.from(String(stored));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyDummyPassword(plain) {
  try {
    crypto.scryptSync(String(plain || ''), DUMMY_SALT, 64, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: SCRYPT_MAXMEM
    });
  } catch {
    // Abaikan
  }
}

function validatePasswordStrength(plain) {
  const pw = String(plain || '');
  if (pw.length < 8) {
    return { valid: false, message: 'Kata sandi baru minimal 8 karakter.' };
  }
  if (pw.length > 128) {
    return { valid: false, message: 'Kata sandi maksimal 128 karakter.' };
  }
  if (!/[A-Z]/.test(pw)) {
    return { valid: false, message: 'Kata sandi wajib mengandung minimal 1 huruf besar (A-Z).' };
  }
  if (!/[a-z]/.test(pw)) {
    return { valid: false, message: 'Kata sandi wajib mengandung minimal 1 huruf kecil (a-z).' };
  }
  if (!/[0-9]/.test(pw)) {
    return { valid: false, message: 'Kata sandi wajib mengandung minimal 1 angka (0-9).' };
  }
  if (WEAK_PASSWORDS.has(pw.toLowerCase())) {
    return { valid: false, message: 'Kata sandi terlalu umum/lemah. Gunakan kombinasi yang lebih unik.' };
  }
  return { valid: true };
}

function generateOpaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

function hashRecoveryCode(code) {
  const norm = String(code || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return crypto.createHmac('sha256', getMasterKey()).update(norm).digest('hex');
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    let raw = '';
    const rand = crypto.randomBytes(8);
    for (let j = 0; j < 8; j++) {
      raw += RECOVERY_ALPHABET[rand[j] % RECOVERY_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) throw new Error('Karakter Base32 secret TOTP tidak valid.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function buildOtpAuthUri({ secret, accountName, issuer = 'si-DD SMAN 1 Gianyar' }) {
  const cleanIssuer = encodeURIComponent(issuer);
  const cleanAccount = encodeURIComponent(String(accountName || 'user'));
  const label = `${cleanIssuer}:${cleanAccount}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${cleanIssuer}&algorithm=SHA1&digits=6&period=30`;
}

function computeTotpAtStep(secretBase32, step) {
  const key = base32Decode(secretBase32);
  const counter = Buffer.alloc(8);
  const bigStep = BigInt(step);
  counter.writeBigUInt64BE(bigStep, 0);

  const hmac = crypto.createHmac('sha1', key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, '0');
}

function verifyTotpCode(secretBase32, code, window = 1, lastUsedStep = 0) {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    return { valid: false, replay: false };
  }
  const currentStep = Math.floor(Date.now() / 1000 / 30);
  const inputBuf = Buffer.from(cleanCode, 'utf8');

  for (let offset = -window; offset <= window; offset++) {
    const step = currentStep + offset;
    if (step < 0) continue;
    const expectedCode = computeTotpAtStep(secretBase32, step);
    const expectedBuf = Buffer.from(expectedCode, 'utf8');
    if (inputBuf.length === expectedBuf.length && crypto.timingSafeEqual(inputBuf, expectedBuf)) {
      if (lastUsedStep && step <= Number(lastUsedStep)) {
        return { valid: false, replay: true };
      }
      return { valid: true, replay: false, step };
    }
  }
  return { valid: false, replay: false };
}

function createRateLimiter({ windowMs, maxAttempts }) {
  const store = new Map();

  function prune(now) {
    for (const [k, entry] of store.entries()) {
      const validTimestamps = entry.filter(ts => now - ts < windowMs);
      if (validTimestamps.length === 0) {
        store.delete(k);
      } else {
        store.set(k, validTimestamps);
      }
    }
  }

  const timer = setInterval(() => prune(Date.now()), Math.min(windowMs, 5 * 60 * 1000));
  if (timer.unref) timer.unref();

  return {
    check(key) {
      const now = Date.now();
      const entries = (store.get(key) || []).filter(ts => now - ts < windowMs);
      store.set(key, entries);
      if (entries.length >= maxAttempts) {
        const oldest = entries[0];
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
        return { allowed: false, remaining: 0, retryAfterSec };
      }
      return { allowed: true, remaining: maxAttempts - entries.length, retryAfterSec: 0 };
    },
    recordFailure(key) {
      const now = Date.now();
      const entries = (store.get(key) || []).filter(ts => now - ts < windowMs);
      entries.push(now);
      store.set(key, entries);
      return entries.length;
    },
    reset(key) {
      store.delete(key);
    }
  };
}

function parseDeviceLabel(userAgent) {
  const ua = String(userAgent || '');
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/curl|node|undici|Postman/i.test(ua)) browser = 'API Client';

  let os = 'Perangkat';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/iPhone|iPad/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return `${browser} • ${os}`;
}

module.exports = {
  getMasterKey,
  encryptSecret,
  decryptSecret,
  hashPassword,
  isHashedPassword,
  needsPasswordRehash,
  verifyPassword,
  verifyDummyPassword,
  validatePasswordStrength,
  generateOpaqueToken,
  hashToken,
  hashRecoveryCode,
  generateRecoveryCodes,
  base32Encode,
  base32Decode,
  generateTotpSecret,
  buildOtpAuthUri,
  computeTotpAtStep,
  verifyTotpCode,
  createRateLimiter,
  parseDeviceLabel
};
