const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { protect } = require('../middleware/auth');
const { createRateLimiter, validateUploadedImage } = require('../middleware/security');
const multer = require('multer');

const path = require('path');
const fs = require('fs');

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png'
};

// Ensure upload directory exists
const uploadDir = path.join(__dirname, '../uploads/kyc');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Configure multer for optimized disk storage
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = MIME_TO_EXT[file.mimetype] || '.jpg';
    cb(null, file.fieldname + '-' + uniqueSuffix + ext);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 }, // 1MB
  fileFilter: (req, file, cb) => {
    if (MIME_TO_EXT[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('Only .png and .jpg format allowed!'), false);
    }
  }
});

const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: 'Too many authentication attempts. Please wait a few minutes and try again.'
});

router.post('/register', authLimiter, authController.register);
router.post('/login', authLimiter, authController.login);
router.post('/setup-admin', authLimiter, authController.setupAdmin);
router.get('/me', protect, authController.getMe);
router.put('/profile', protect, authController.updateProfile);
router.post('/delete', protect, authController.requestDeletion);
router.post('/invite', protect, authController.generateInvite);

// Wrap multer to catch errors and return JSON
router.post('/kyc', protect, (req, res, next) => {
  upload.single('gov_id')(req, res, function (err) {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.message });
    } else if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
}, validateUploadedImage, authController.uploadGovId);

router.post('/verify-password', authLimiter, protect, authController.verifyPassword);
router.post('/change-password', authLimiter, protect, authController.changePassword);

module.exports = router;
