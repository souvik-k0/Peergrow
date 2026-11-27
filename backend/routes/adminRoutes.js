const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { protect, restrictTo } = require('../middleware/auth');

// Protect all routes and restrict to superadmin
router.use(protect);
router.use(restrictTo('superadmin'));

// Dashboard Stats
router.get('/stats', adminController.getDashboardStats);

// User Management
router.get('/users', adminController.getAllUsers);
router.post('/user-status', adminController.updateUserStatus);
router.delete('/user/:userId', adminController.deleteUser); // New Hard Delete Route
router.post('/kyc-status', adminController.updateKycStatus);

// Income Settings & Manual Trigger
router.post('/income-settings', adminController.updateIncomeSettings);
router.post('/trigger-income', adminController.triggerDailyIncome);

// Deposit/Withdrawal Approvals
router.get('/deposits', adminController.getDepositRequests);
router.get('/withdrawals', adminController.getWithdrawalRequests);
router.post('/approve-deposit', adminController.approveDeposit);
router.post('/approve-withdrawal', adminController.approveWithdrawal);

router.get('/wealth-buddy', adminController.getWealthBuddyRequests);
router.post('/approve-wealth-buddy', adminController.approveWealthBuddy);
router.post('/bulk-deactivate-buddy', adminController.bulkDeactivateWealthBuddy);

// Transactions
router.get('/transactions', adminController.getAllTransactions);

module.exports = router;
