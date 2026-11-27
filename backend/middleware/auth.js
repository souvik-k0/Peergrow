const db = require('../config/database');
const { verifyToken } = require('../utils/localAuth');

const protect = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) return res.status(401).json({ error: 'No authorization token provided.' });
    const claims = verifyToken(authHeader.slice(7).trim());
    const row = await db.first('profiles', { id: claims.sub });
    const account = row ? await db.first('auth_users', { id: claims.sub }) : null;
    const profile = row && account ? { ...row, token_version: account.token_version || 0 } : null;
    if (!profile) return res.status(401).json({ error: 'Account not found.' });
    if (Number(profile.token_version) !== Number(claims.ver || 0)) return res.status(401).json({ error: 'Session expired. Please log in again.' });
    if (!['active', 'pending_deletion'].includes(profile.status)) return res.status(403).json({ error: 'Account is deactivated.' });
    delete profile.token_version;
    req.user = profile;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'SyntaxError' || /token|expired/i.test(error.message)) return res.status(401).json({ error: 'Invalid or expired token.' });
    console.error('Authentication middleware error:', error);
    return res.status(500).json({ error: 'Internal server authentication error.' });
  }
};

const restrictTo = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) return res.status(403).json({ error: `Role '${req.user.role}' is not authorized to access this resource.` });
  return next();
};

module.exports = { protect, restrictTo, invalidateProfileCache: () => {} };
