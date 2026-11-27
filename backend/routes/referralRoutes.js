const express = require('express');
const router = express.Router();
const referralController = require('../controllers/referralController');
const { protect } = require('../middleware/auth');

router.use(protect);

router.get('/tree', referralController.getReferralTree);
router.get('/stats', referralController.getReferralStats);

module.exports = router;
