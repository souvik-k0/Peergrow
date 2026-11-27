const express = require('express');
const router = express.Router();
const walletController = require('../controllers/walletController');
const { protect } = require('../middleware/auth');
const { validateUploadedImage } = require('../middleware/security');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png'
};

const uploadDir = path.join(__dirname, '../uploads/deposits');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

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
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
  fileFilter: (req, file, cb) => {
    if (MIME_TO_EXT[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG and PNG images are allowed!'), false);
    }
  }
});

router.use(protect);

router.get('/balance', walletController.getWallet);
router.get('/transactions', walletController.getTransactions);
router.get('/deposits', walletController.getOwnDeposits);

// Wrap multer to catch errors and return JSON
router.post('/deposit', (req, res, next) => {
  upload.single('proof')(req, res, function (err) {
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: err.message });
    } else if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
}, validateUploadedImage, walletController.createDepositRequest);

router.post('/withdraw', walletController.createWithdrawalRequest);
router.post('/wealth-buddy/request', walletController.requestWealthBuddy);
router.get('/wealth-buddy/status', walletController.getWealthBuddyStatus);

module.exports = router;
