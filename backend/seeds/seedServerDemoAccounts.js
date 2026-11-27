// Run with `npm run seed:server-demo` on the hosted server.
// This script always targets the MySQL database and never seeds local JSON.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
process.env.NODE_ENV = 'production';

const crypto = require('crypto');
const fs = require('fs');
const mysql = require('mysql2/promise');
const db = require('../config/database');
const { hashPassword } = require('../utils/localAuth');

async function ensureSchema() {
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME
  });
  try {
    const schema = fs.readFileSync(path.join(__dirname, '../database/schema.mysql.sql'), 'utf8');
    const statements = schema.split(/;\s*(?:\r?\n|$)/).map(statement => statement.trim()).filter(Boolean);
    for (const statement of statements) await connection.query(statement);
  } finally {
    await connection.end();
  }
}

async function createAccount({ email, password, name, role }) {
  const normalizedEmail = email.trim().toLowerCase();
  if (await db.first('auth_users', { email: normalizedEmail })) return false;

  const id = crypto.randomUUID();
  const password_hash = await hashPassword(password);
  await db.transaction(async tx => {
    if (await tx.first('auth_users', { email: normalizedEmail })) return;
    await tx.insert('auth_users', { id, email: normalizedEmail, password_hash, token_version: 0 });
    await tx.insert('profiles', {
      id,
      member_id: `PR-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      name,
      email: normalizedEmail,
      phone: null,
      role,
      status: 'active',
      referral_code: null,
      parent_id: null,
      wealth_buddy_status: 'inactive',
      kyc_status: 'pending'
    });
    await tx.insert('wallets', { user_id: id, balance: 0, total_credits: 0, total_debits: 0 });
  });
  return true;
}

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@peergrow.com';
  const memberEmail = process.env.SEED_MEMBER_EMAIL || 'member@peergrow.com';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  const memberPassword = process.env.SEED_MEMBER_PASSWORD;

  if (!process.env.DB_HOST || !process.env.DB_NAME || !process.env.DB_USER || !process.env.DB_PASSWORD) {
    throw new Error('Set DB_HOST, DB_NAME, DB_USER, and DB_PASSWORD in the server .env first.');
  }
  if (!adminPassword || !memberPassword) {
    throw new Error('Set SEED_ADMIN_PASSWORD and SEED_MEMBER_PASSWORD in the server .env first.');
  }
  if (adminPassword.length < 8 || memberPassword.length < 8) {
    throw new Error('Demo account passwords must be at least 8 characters.');
  }
  if (adminEmail.toLowerCase() === memberEmail.toLowerCase()) {
    throw new Error('Admin and member emails must be different.');
  }

  await ensureSchema();
  await db.checkDatabase();
  const adminCreated = await createAccount({ email: adminEmail, password: adminPassword, name: 'Super Admin', role: 'superadmin' });
  const memberCreated = await createAccount({ email: memberEmail, password: memberPassword, name: 'Initial Member', role: 'member' });
  console.log(`MySQL demo seed complete. Admin ${adminCreated ? 'created' : 'already exists'}; member ${memberCreated ? 'created' : 'already exists'}.`);
  console.log(`Admin email: ${adminEmail.toLowerCase()}`);
  console.log(`Member email: ${memberEmail.toLowerCase()}`);
  console.log('Passwords are read from SEED_ADMIN_PASSWORD and SEED_MEMBER_PASSWORD; existing accounts are not changed.');
}

main().catch(error => {
  console.error('MySQL demo seed failed:', error.message);
  process.exitCode = 1;
});
