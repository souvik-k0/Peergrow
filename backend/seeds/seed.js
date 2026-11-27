require('dotenv').config();
const crypto = require('crypto');
const db = require('../config/database');
const { hashPassword } = require('../utils/localAuth');

async function createAccount({ email, password, name, role }) {
  const normalizedEmail = email.trim().toLowerCase();
  if (await db.first('auth_users', { email: normalizedEmail })) return false;
  const password_hash = await hashPassword(password);
  await db.transaction(async tx => {
    if (await tx.first('auth_users', { email: normalizedEmail })) return;
    const id = crypto.randomUUID();
    await tx.insert('auth_users', { id, email: normalizedEmail, password_hash, token_version: 0 });
    await tx.insert('profiles', {
      id, member_id: `PR-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      name, email: normalizedEmail, phone: null, role, status: 'active',
      referral_code: null, parent_id: null, wealth_buddy_status: 'inactive', kyc_status: 'pending'
    });
    await tx.insert('wallets', { user_id: id, balance: 0, total_credits: 0, total_debits: 0 });
  });
  return true;
}

async function seed() {
  try {
    const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@peergrow.com';
    const memberEmail = process.env.SEED_MEMBER_EMAIL || 'member@peergrow.com';
    if (!process.env.SEED_ADMIN_PASSWORD || !process.env.SEED_MEMBER_PASSWORD) {
      throw new Error('Set SEED_ADMIN_PASSWORD and SEED_MEMBER_PASSWORD before running npm run seed.');
    }
    if (process.env.SEED_ADMIN_PASSWORD.length < 8 || process.env.SEED_MEMBER_PASSWORD.length < 8) {
      throw new Error('Seed passwords must be at least 8 characters.');
    }
    await db.checkDatabase();
    if (db.mode === 'mysql') await db.initializeSchema();
    const adminCreated = await createAccount({ email: adminEmail, password: process.env.SEED_ADMIN_PASSWORD, name: 'Super Admin', role: 'superadmin' });
    const memberCreated = await createAccount({ email: memberEmail, password: process.env.SEED_MEMBER_PASSWORD, name: 'Initial Member', role: 'member' });
    console.log(`${db.mode} seed complete. Admin ${adminCreated ? 'created' : 'already exists'}; member ${memberCreated ? 'created' : 'already exists'}.`);
    if (db.mode === 'json') console.log(`Database file: ${db.filePath}`);
  } catch (error) {
    console.error('Seed failed:', error.message);
    process.exitCode = 1;
  }
}

seed();
