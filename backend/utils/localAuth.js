const crypto = require('crypto');

const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
const secret = process.env.AUTH_TOKEN_SECRET || (process.env.NODE_ENV === 'production' ? null : 'peergrow-local-development-secret-change-me');

function tokenSecret() {
  if (!secret) throw new Error('AUTH_TOKEN_SECRET must be set in production');
  return secret;
}

function signToken(userId, version = 0) {
  const payload = Buffer.from(JSON.stringify({ sub: userId, ver: Number(version) || 0, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS })).toString('base64url');
  const signature = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifyToken(token) {
  const [payload, signature, extra] = String(token || '').split('.');
  if (!payload || !signature || extra) throw new Error('Invalid token');
  const expected = crypto.createHmac('sha256', tokenSecret()).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new Error('Invalid token');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (!claims.sub || !claims.exp || claims.exp <= Math.floor(Date.now() / 1000)) throw new Error('Expired token');
  return claims;
}

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, derivedKey) => {
      if (error) return reject(error);
      resolve(`scrypt$16384$8$1$${salt.toString('base64url')}$${derivedKey.toString('base64url')}`);
    });
  });
}

function verifyPassword(password, stored) {
  return new Promise((resolve, reject) => {
    try {
      const [scheme, n, r, p, saltText, hashText] = String(stored || '').split('$');
      if (scheme !== 'scrypt' || !saltText || !hashText) return resolve(false);
      const expected = Buffer.from(hashText, 'base64url');
      crypto.scrypt(password, Buffer.from(saltText, 'base64url'), expected.length, { N: Number(n), r: Number(r), p: Number(p) }, (error, derivedKey) => {
        if (error) return reject(error);
        resolve(derivedKey.length === expected.length && crypto.timingSafeEqual(derivedKey, expected));
      });
    } catch (error) { reject(error); }
  });
}

module.exports = { signToken, verifyToken, hashPassword, verifyPassword };
