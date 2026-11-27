const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');
const { initDailyIncomeJob } = require('./jobs/dailyIncome');
const db = require('./config/database');
const { protect } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 5000;
const isProduction = process.env.NODE_ENV === 'production';

// Trust reverse proxy headers on cPanel / Apache / Nginx / Cloudflare
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Strict CORS: allow same-origin or explicitly configured CORS_ORIGIN origins
const allowedOrigins = new Set(
  String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)
);
app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (!isProduction && allowedOrigins.size === 0) return callback(null, true);
    if (allowedOrigins.has(origin)) return callback(null, true);
    return callback(null, false);
  }
}));

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// cPanel / Passenger can mount this app below a URL prefix such as /peergrow.
const appBasePath = String(process.env.APP_BASE_PATH || process.env.PASSENGER_BASE_URI || '').trim().replace(/\/+$/, '');
if (appBasePath && appBasePath !== '/') {
  app.use((req, res, next) => {
    const requestPath = req.path;
    if (requestPath === appBasePath) {
      return res.redirect(301, `${appBasePath}/${req.url.slice(requestPath.length).replace(/^\?/, '?')}`);
    }
    if (requestPath.startsWith(`${appBasePath}/`)) {
      req.url = req.url.slice(appBasePath.length) || '/';
    }
    next();
  });
}

// Static frontend files with sensible shared-hosting cache headers
app.use(express.static(path.join(__dirname, '../frontend/public'), {
  extensions: ['html', 'htm'],
  maxAge: isProduction ? '1h' : 0,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html') || filePath.endsWith('.htm')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// Authenticated access for KYC & deposit proof uploads (never publicly exposed)
const ALLOWED_UPLOAD_FOLDERS = new Set(['kyc', 'deposits']);
app.get('/uploads/:folder/:filename', protect, async (req, res) => {
  try {
    const folder = String(req.params.folder || '');
    const rawName = String(req.params.filename || '');
    const safeName = path.basename(rawName);
    if (!ALLOWED_UPLOAD_FOLDERS.has(folder) || !safeName || safeName !== rawName || !/^[a-zA-Z0-9._-]+$/.test(safeName)) {
      return res.status(400).json({ error: 'Invalid file path.' });
    }

    const expectedUrl = `/uploads/${folder}/${safeName}`;
    if (req.user.role !== 'superadmin') {
      if (folder === 'kyc') {
        if (req.user.gov_id_url !== expectedUrl) {
          return res.status(403).json({ error: 'Not authorized to access this document.' });
        }
      } else if (folder === 'deposits') {
        const ownDeposit = await db.first('deposit_requests', { user_id: req.user.id, proof_url: expectedUrl });
        if (!ownDeposit) {
          return res.status(403).json({ error: 'Not authorized to access this proof.' });
        }
      }
    }

    const uploadsRoot = path.resolve(__dirname, 'uploads', folder);
    const targetPath = path.resolve(uploadsRoot, safeName);
    if (!targetPath.startsWith(uploadsRoot + path.sep) || !fs.existsSync(targetPath)) {
      return res.status(404).json({ error: 'File not found.' });
    }

    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'inline');
    return res.sendFile(targetPath);
  } catch (error) {
    console.error('Protected upload error:', error.message);
    return res.status(500).json({ error: 'Could not load file.' });
  }
});

// Prevent caching on API responses
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Routes
app.use('/api/auth', require('./routes/authRoutes'));
app.use('/api/admin', require('./routes/adminRoutes'));
app.use('/api/wallet', require('./routes/walletRoutes'));
app.use('/api/referral', require('./routes/referralRoutes'));
app.use('/api/invites', require('./routes/inviteRoutes'));

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await db.checkDatabase();
    const databaseName = db.mode === 'mysql' ? 'MySQL database' : 'local JSON database';
    res.json({
      status: 'ok',
      env: isProduction ? 'production' : 'development',
      message: `Peergrow API and ${databaseName} are connected`
    });
  } catch (error) {
    console.error('Health check database error:', error.message);
    res.status(503).json({ status: 'error', message: 'Database is unavailable' });
  }
});

// Start the long-running Express server when launched with `node backend/server.js`.
if (require.main === module) {
  db.checkDatabase().then(() => {
    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      if (db.mode === 'json') console.log(`Local JSON database: ${db.filePath}`);
      else console.log(`MySQL database mode enabled for ${process.env.DB_NAME}`);
      initDailyIncomeJob();
    });

    const shutdown = async (signal) => {
      console.log(`Received ${signal}, shutting down gracefully...`);
      server.close(async () => {
        if (db.pool && typeof db.pool.end === 'function') {
          try { await db.pool.end(); } catch {}
        }
        process.exit(0);
      });
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  }).catch(error => {
    console.error('Could not initialize database:', error.message);
    process.exitCode = 1;
  });
}

// Export the Express app for hosting integrations that import it.
module.exports = app;
