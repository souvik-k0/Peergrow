const crypto = require('crypto');
const db = require('../config/database');
const { hashPassword, verifyPassword, signToken } = require('../utils/localAuth');
const { invalidateProfileCache } = require('../middleware/auth');

const publicUser = profile => {
  const { password_hash, token_version, ...user } = profile;
  return user;
};

async function createUserAccount(tx, { email, password_hash, name, phone, role = 'member', parent_id = null, referral_code = null }) {
  if (await tx.first('auth_users', { email })) {
    const error = new Error('An account with this email already exists.');
    error.code = 'EMAIL_EXISTS';
    throw error;
  }
  const id = crypto.randomUUID();
  const member_id = `PR-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  await tx.insert('auth_users', { id, email, password_hash, token_version: 0 });
  await tx.insert('profiles', {
    id, member_id, name, email, phone: phone || null, role, status: 'active',
    referral_code, parent_id, wealth_buddy_status: 'inactive', kyc_status: 'pending'
  });
  await tx.insert('wallets', { user_id: id, balance: 0, total_credits: 0, total_debits: 0 });
  return { id, member_id, name, email, phone: phone || null, role, status: 'active', referral_code, parent_id, token_version: 0 };
}

function issueSession(profile, res, status = 200, message = 'Login successful') {
  res.status(status).json({ message, token: signToken(profile.id, profile.token_version || 0), user: publicUser(profile) });
}

exports.register = async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const phone = String(body.phone || '').trim();
  const referralCode = String(body.referralCode || '').trim().toUpperCase();
  if (!name || !email || !password || !phone) return res.status(400).json({ error: 'Name, email, phone, and password are required.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });

  try {
    const password_hash = await hashPassword(password);
    const profile = await db.transaction(async tx => {
      let parent_id = null, role = 'independent', referral_code = null, invite = null;
      if (referralCode) {
        invite = await tx.firstForUpdate('invites', { code: referralCode, is_used: false });
        if (!invite || !invite.owner_id) {
          const error = new Error('This invitation is invalid, expired, or has already been used.');
          error.code = 'INVALID_INVITE';
          throw error;
        }
        const owner = await tx.first('profiles', { id: invite.owner_id });
        if (!owner) {
          const error = new Error('The invitation owner no longer exists.');
          error.code = 'INVALID_INVITE';
          throw error;
        }
        parent_id = owner.id;
        if (owner.role === 'superadmin') role = 'member';
        else if (owner.role === 'member') role = 'submember';
        else if (owner.role === 'independent') role = 'ind_member';
        else {
          const error = new Error('This account cannot invite new members.');
          error.code = 'INVALID_INVITE';
          throw error;
        }
        if (role === 'member') referral_code = crypto.randomBytes(4).toString('hex').toUpperCase();
      }

      const created = await createUserAccount(tx, { email, password_hash, name, phone, role, parent_id, referral_code });
      if (invite) {
        await tx.update('invites', { id: invite.id }, { is_used: true });
        const parentWallet = await tx.firstForUpdate('wallets', { user_id: parent_id });
        if (parentWallet) await tx.update('wallets', { user_id: parent_id }, {
          balance: Math.round((Number(parentWallet.balance || 0) + 1) * 100) / 100,
          total_credits: Math.round((Number(parentWallet.total_credits || 0) + 1) * 100) / 100,
          updated_at: new Date()
        });
        await tx.insert('transactions', { user_id: parent_id, type: 'referral_bonus', amount: 1, description: `Referral bonus for recruiting ${name}` });
      }
      return created;
    });
    return issueSession(profile, res, 201, 'Account created successfully.');
  } catch (error) {
    if (error.code === 'EMAIL_EXISTS') return res.status(409).json({ error: error.message });
    if (error.code === 'INVALID_INVITE') return res.status(400).json({ error: error.message });
    console.error('Registration error:', error);
    return res.status(500).json({ error: 'Could not create account.' });
  }
};

exports.login = async (req, res) => {
  try {
    const body = req.body || {};
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
    const account = await db.first('auth_users', { email });
    const userProfile = account ? await db.first('profiles', { id: account.id }) : null;
    const profile = userProfile ? { ...userProfile, password_hash: account.password_hash, token_version: account.token_version || 0 } : null;
    if (!profile || !(await verifyPassword(password, profile.password_hash))) return res.status(401).json({ error: 'Invalid email or password.' });
    if (profile.status !== 'active' && profile.status !== 'pending_deletion') return res.status(403).json({ error: 'Account is deactivated.' });
    return issueSession(profile, res);
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ error: 'Could not authenticate.' });
  }
};

exports.getMe = async (req, res) => {
  try {
    const parent = req.user.parent_id ? await db.first('profiles', { id: req.user.parent_id }) : null;
    const parent_info = parent ? { name: parent.name, email: parent.email, phone: parent.phone } : null;
    res.json({ ...req.user, parent_info });
  } catch { res.json(req.user); }
};

exports.updateProfile = async (req, res) => {
  const maxLengths = {
    name: 160,
    phone: 40,
    bank_name: 160,
    bank_account: 100,
    bank_ifsc: 32,
    upi_id: 100
  };
  const changes = {};
  for (const [key, maxLen] of Object.entries(maxLengths)) {
    if (req.body?.[key] !== undefined) {
      if (typeof req.body[key] !== 'string' && req.body[key] !== null) {
        return res.status(400).json({ error: `Invalid value for ${key}.` });
      }
      const trimmed = String(req.body[key] ?? '').trim();
      if ((key === 'name' || key === 'phone') && !trimmed) {
        return res.status(400).json({ error: `${key === 'name' ? 'Name' : 'Phone'} cannot be empty.` });
      }
      if (trimmed.length > maxLen) {
        return res.status(400).json({ error: `${key} must be at most ${maxLen} characters.` });
      }
      changes[key] = trimmed || null;
    }
  }
  if (!Object.keys(changes).length) return res.status(400).json({ error: 'No profile changes provided.' });
  try {
    changes.updated_at = new Date();
    await db.update('profiles', { id: req.user.id }, changes);
    invalidateProfileCache(req.user.id);
    const profile = await db.first('profiles', { id: req.user.id });
    res.json(publicUser(profile));
  } catch (error) { res.status(500).json({ error: error.message || 'Failed to update profile.' }); }
};

exports.uploadGovId = async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Please upload a valid JPG or PNG file.' });
  try {
    const profile = await db.first('profiles', { id: req.user.id });
    if (!profile || ['name', 'phone', 'bank_name', 'bank_account', 'bank_ifsc', 'upi_id'].some(key => !profile[key])) {
      return res.status(400).json({ error: 'Please fill in all personal and bank details and save before uploading your ID.' });
    }
    const changes = { gov_id_url: `/uploads/kyc/${req.file.filename}`, kyc_status: 'submitted', kyc_rejection_reason: null, updated_at: new Date() };
    await db.update('profiles', { id: req.user.id }, changes);
    invalidateProfileCache(req.user.id);
    const updated = await db.first('profiles', { id: req.user.id });
    res.json({ message: 'KYC document submitted successfully. Waiting for admin approval.', profile: publicUser(updated) });
  } catch (error) { res.status(500).json({ error: error.message || 'Server error processing file upload.' }); }
};

exports.requestDeletion = async (req, res) => {
  try {
    await db.update('profiles', { id: req.user.id }, { status: 'pending_deletion', updated_at: new Date() });
    invalidateProfileCache(req.user.id);
    res.json({ message: 'Deletion request submitted successfully.' });
  } catch (error) { res.status(500).json({ error: error.message || 'Failed to request deletion.' }); }
};

exports.generateInvite = async (req, res) => {
  if (!['superadmin', 'member', 'independent'].includes(req.user.role)) return res.status(403).json({ error: 'Not authorized to generate invites.' });
  try {
    const invite = await db.insert('invites', { code: crypto.randomBytes(4).toString('hex').toUpperCase(), owner_id: req.user.id, is_used: false });
    res.json(invite);
  } catch (error) { res.status(500).json({ error: error.message || 'Failed to generate invite.' }); }
};

exports.setupAdmin = async (req, res) => {
  const body = req.body || {};
  const expectedKey = String(process.env.ADMIN_SETUP_KEY || '');
  const providedKey = String(body.setupKey || '');
  const expectedBuf = Buffer.from(expectedKey, 'utf8');
  const providedBuf = Buffer.from(providedKey, 'utf8');
  if (!expectedKey || expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return res.status(403).json({ error: 'Invalid or missing setup key.' });
  }
  if (!body.name || !body.email || !body.password || !body.phone) return res.status(400).json({ error: 'Please provide name, email, phone, and password.' });
  if (String(body.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  try {
    const password_hash = await hashPassword(String(body.password));
    const profile = await db.transaction(async tx => {
      if (await tx.first('profiles', { role: 'superadmin' })) {
        const error = new Error('Initial admin setup has already been completed.');
        error.code = 'ADMIN_EXISTS';
        throw error;
      }
      return createUserAccount(tx, {
        name: String(body.name).trim(), email: String(body.email).trim().toLowerCase(),
        password_hash, phone: String(body.phone).trim(), role: 'superadmin'
      });
    });
    res.status(201).json({ message: 'Super Admin created successfully. You can now login.', email: profile.email });
  } catch (error) {
    if (error.code === 'ADMIN_EXISTS') return res.status(409).json({ error: error.message });
    if (error.code === 'EMAIL_EXISTS') return res.status(409).json({ error: error.message });
    console.error('Admin setup error:', error);
    res.status(500).json({ error: 'Setup failed.' });
  }
};

exports.verifyPassword = async (req, res) => {
  try {
    const account = await db.first('auth_users', { id: req.user.id });
    if (!req.body?.currentPassword || !account || !(await verifyPassword(req.body.currentPassword, account.password_hash))) return res.status(401).json({ error: 'Incorrect current password.' });
    res.json({ message: 'Password verified successfully.' });
  } catch (error) { res.status(500).json({ error: error.message || 'Could not verify password.' }); }
};

exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current password and new password are required.' });
    if (newPassword.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
    const account = await db.first('auth_users', { id: req.user.id });
    if (!account || !(await verifyPassword(currentPassword, account.password_hash))) return res.status(401).json({ error: 'Incorrect current password.' });
    const password_hash = await hashPassword(newPassword);
    const token_version = await db.transaction(async tx => {
      await tx.update('auth_users', { id: req.user.id }, { password_hash, token_version: (account.token_version || 0) + 1, updated_at: new Date().toISOString() });
      return (account.token_version || 0) + 1;
    });
    res.json({ message: 'Password changed successfully.', token: signToken(req.user.id, token_version) });
  } catch (error) { res.status(500).json({ error: error.message || 'Could not change password.' }); }
};
