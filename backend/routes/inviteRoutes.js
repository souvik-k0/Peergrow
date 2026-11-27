const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { protect } = require('../middleware/auth');

// All invite generation requires authentication
router.post('/generate', protect, authController.generateInvite);

module.exports = router;
