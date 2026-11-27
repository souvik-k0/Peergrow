const db = require('../config/database');
const { invalidateProfileCache } = require('../middleware/auth');

const roundCurrency = value => Math.round(Number(value) * 100) / 100;
const ALLOWED_TARGET_GROUPS = new Set(['l1', 'l2', 'independent', 'members', 'all']);

/**
 * Get Super Admin Dashboard Overview Stats
 */
exports.getDashboardStats = async (req, res) => {
  try {
    // Fire all independent queries IN PARALLEL — eliminates sequential waterfall latency
    const [
      { count: totalUsers },
      { count: totalMembers },
      { count: totalSubMembers },
      { count: totalIndependent },
      { count: totalIndMember },
      { count: totalAdmins },
      { data: walletStats },
      { data: adminWallet },
      { count: pendingDeposits },
      { count: pendingWithdrawals },
      { data: approvedDeposits },
      { data: approvedWithdrawals },
      { data: incomeSettingsData }
    ] = await Promise.all([
      db.table('profiles').select('*', { count: 'exact', head: true }).neq('role', 'superadmin'),
      db.table('profiles').select('*', { count: 'exact', head: true }).eq('role', 'member'),
      db.table('profiles').select('*', { count: 'exact', head: true }).eq('role', 'submember'),
      db.table('profiles').select('*', { count: 'exact', head: true }).eq('role', 'independent'),
      db.table('profiles').select('*', { count: 'exact', head: true }).eq('role', 'ind_member'),
      db.table('profiles').select('*', { count: 'exact', head: true }).eq('role', 'superadmin'),
      db.table('wallets').select('balance, total_credits, total_debits'),
      db.table('wallets').select('balance, total_credits, total_debits').eq('user_id', req.user.id).single(),
      db.table('deposit_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
      db.table('withdrawal_requests').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
      db.table('deposit_requests').select('amount').eq('status', 'approved'),
      db.table('withdrawal_requests').select('amount').eq('status', 'approved'),
      db.table('daily_income_settings').select('*').limit(1).maybeSingle()
    ]);

    const totalWalletBalance = (walletStats || []).reduce((acc, w) => acc + Number(w.balance), 0);
    const totalCredits       = (walletStats || []).reduce((acc, w) => acc + Number(w.total_credits), 0);
    const totalDebits        = (walletStats || []).reduce((acc, w) => acc + Number(w.total_debits), 0);
    const totalDeposits      = (approvedDeposits || []).reduce((acc, r) => acc + Number(r.amount), 0);
    const totalWithdrawals   = (approvedWithdrawals || []).reduce((acc, r) => acc + Number(r.amount), 0);
    const platformBalance    = totalDeposits - totalWithdrawals;

    const incomeSettings = incomeSettingsData || {
      is_enabled: false, amount: 10, target_group: 'all', last_run_date: null
    };

    res.json({
      stats: {
        totalUsers, totalMembers, totalSubMembers, totalIndependent, totalIndMember, totalAdmins,
        totalWalletBalance,
        adminWalletBalance: adminWallet?.balance || 0,
        adminTotalCredits:  adminWallet?.total_credits || 0,
        adminTotalDebits:   adminWallet?.total_debits || 0,
        pendingDeposits, pendingWithdrawals,
        totalCredits, totalDebits, platformBalance
      },
      incomeSettings
    });
  } catch (error) {
    console.error('Admin Dashboard Stats Error:', error);
    res.status(500).json({ error: 'Failed to fetch dashboard stats' });
  }
};

/**
 * User Management: List all users with profiles
 */
exports.getAllUsers = async (req, res) => {
  // Prevent caching
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  
  try {
    const { data: users, error } = await db
      .table('profiles')
      .select(`
        *,
        wallets (balance),
        parent:parent_id (id, name, email)
      `)
      .neq('id', req.user.id)
      .neq('role', 'superadmin')
      .order('created_at', { ascending: true });

    if (error) throw error;
    res.json(users);
  } catch (error) {
    console.error('Get All Users Error:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
};

/**
 * Update user status (active/inactive)
 */
exports.updateUserStatus = async (req, res) => {
  const { userId, status } = req.body || {};
  if (!userId || !['active', 'inactive'].includes(status)) {
    return res.status(400).json({ error: 'Valid userId and status ("active" or "inactive") are required' });
  }
  if (userId === req.user.id) {
    return res.status(400).json({ error: 'You cannot change your own status' });
  }
  try {
    const target = await db.first('profiles', { id: userId });
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target.role === 'superadmin') return res.status(403).json({ error: 'Cannot modify a superadmin account' });

    const { error } = await db
      .table('profiles')
      .update({ status, updated_at: new Date() })
      .eq('id', userId);

    if (error) throw error;
    invalidateProfileCache(userId);
    res.json({ message: `User status updated to ${status}` });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update user status' });
  }
};

/**
 * Global Daily Income Settings
 */
exports.updateIncomeSettings = async (req, res) => {
  const { is_enabled, amount, target_group } = req.body || {};
  try {
    const payload = { updated_at: new Date() };
    if (is_enabled !== undefined) payload.is_enabled = Boolean(is_enabled);
    if (amount !== undefined) {
      const parsedAmount = roundCurrency(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0 || parsedAmount > 100000) {
        return res.status(400).json({ error: 'Daily income amount must be between $0.01 and $100,000.00' });
      }
      payload.amount = parsedAmount;
    }
    if (target_group !== undefined) {
      if (!ALLOWED_TARGET_GROUPS.has(target_group)) {
        return res.status(400).json({ error: 'Invalid target group' });
      }
      payload.target_group = target_group;
    }

    const { data: existing } = await db
      .table('daily_income_settings')
      .select('id')
      .limit(1)
      .maybeSingle();

    let result;
    if (existing) {
      result = await db
        .table('daily_income_settings')
        .update(payload)
        .eq('id', existing.id);
    } else {
      result = await db
        .table('daily_income_settings')
        .insert(payload);
    }

    if (result.error) throw result.error;
    res.json({ message: 'Daily income settings updated' });
  } catch (error) {
    console.error('Update Income Settings Error:', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
};

/**
 * Deposit Approval Logic (atomic transaction)
 */
exports.approveDeposit = async (req, res) => {
  const { depositId, action, reason } = req.body || {};
  const adminId = req.user.id;

  if (!depositId || !['approved', 'rejected'].includes(action)) {
    return res.status(400).json({ error: 'Valid depositId and action ("approved" or "rejected") are required' });
  }

  try {
    await db.transaction(async tx => {
      const deposit = await tx.firstForUpdate('deposit_requests', { id: depositId });
      if (!deposit) {
        const err = new Error('Deposit request not found');
        err.status = 404;
        throw err;
      }
      if (deposit.status !== 'pending') {
        const err = new Error('Request already processed');
        err.status = 400;
        throw err;
      }

      if (action === 'approved') {
        await tx.update('deposit_requests', { id: depositId }, {
          status: 'approved',
          reviewed_by: adminId,
          reviewed_at: new Date()
        });

        let wallet = await tx.firstForUpdate('wallets', { user_id: deposit.user_id });
        if (!wallet) {
          wallet = await tx.insert('wallets', {
            user_id: deposit.user_id,
            balance: 0,
            total_credits: 0,
            total_debits: 0
          });
        }

        const depositAmount = roundCurrency(deposit.amount);
        await tx.update('wallets', { user_id: deposit.user_id }, {
          balance: roundCurrency(Number(wallet.balance) + depositAmount),
          total_credits: roundCurrency(Number(wallet.total_credits || 0) + depositAmount),
          updated_at: new Date()
        });

        await tx.insert('transactions', {
          user_id: deposit.user_id,
          type: 'credit',
          amount: depositAmount,
          description: `Deposit approved: ${deposit.payment_method}`,
          reference_id: depositId,
          status: 'completed'
        });
      } else {
        const cleanReason = String(reason || '').trim().slice(0, 500) || 'Information is incorrect';
        await tx.update('deposit_requests', { id: depositId }, {
          status: 'rejected',
          rejection_reason: cleanReason,
          reviewed_by: adminId,
          reviewed_at: new Date()
        });

        await tx.insert('transactions', {
          user_id: deposit.user_id,
          type: 'alert',
          amount: 0,
          description: `Deposit rejected: ${cleanReason}`,
          reference_id: depositId,
          status: 'completed'
        });
      }
    });

    res.json({
      message: action === 'approved' ? 'Deposit approved and wallet credited' : 'Deposit request rejected'
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Deposit Approval Error:', error);
    res.status(500).json({ error: 'Failed to process deposit' });
  }
};

/**
 * Withdrawal Approval Logic (atomic transaction)
 */
exports.approveWithdrawal = async (req, res) => {
  const { withdrawalId, action, transactionId } = req.body || {};
  const adminId = req.user.id;

  if (!withdrawalId || !['approved', 'rejected'].includes(action)) {
    return res.status(400).json({ error: 'Valid withdrawalId and action ("approved" or "rejected") are required' });
  }

  try {
    await db.transaction(async tx => {
      const withdrawal = await tx.firstForUpdate('withdrawal_requests', { id: withdrawalId });
      if (!withdrawal) {
        const err = new Error('Withdrawal request not found');
        err.status = 404;
        throw err;
      }
      if (withdrawal.status !== 'pending') {
        const err = new Error('Request already processed');
        err.status = 400;
        throw err;
      }

      if (action === 'approved') {
        const wallet = await tx.firstForUpdate('wallets', { user_id: withdrawal.user_id });
        if (!wallet || Number(wallet.balance) < Number(withdrawal.amount)) {
          const err = new Error('Insufficient wallet balance');
          err.status = 400;
          throw err;
        }

        const cleanTxId = transactionId ? String(transactionId).trim().slice(0, 255) : null;

        await tx.update('withdrawal_requests', { id: withdrawalId }, {
          status: 'approved',
          transaction_id: cleanTxId,
          reviewed_by: adminId,
          reviewed_at: new Date()
        });

        const grossAmount = roundCurrency(withdrawal.amount);
        const debitLogAmount = roundCurrency(withdrawal.net_amount || withdrawal.amount);

        await tx.update('wallets', { user_id: withdrawal.user_id }, {
          balance: roundCurrency(Number(wallet.balance) - grossAmount),
          total_debits: roundCurrency(Number(wallet.total_debits || 0) + debitLogAmount),
          updated_at: new Date()
        });

        await tx.insert('transactions', {
          user_id: withdrawal.user_id,
          type: 'debit',
          amount: debitLogAmount,
          description: `Withdrawal payout ${cleanTxId ? `(Ref: ${cleanTxId})` : ''} - Gross Requested: $${grossAmount.toFixed(2)}, Fee deducted: $${roundCurrency(withdrawal.fee || 0).toFixed(2)}`,
          transaction_id: cleanTxId,
          reference_id: withdrawalId,
          status: 'completed'
        });
      } else {
        await tx.update('withdrawal_requests', { id: withdrawalId }, {
          status: 'rejected',
          reviewed_by: adminId,
          reviewed_at: new Date()
        });
      }
    });

    res.json({ message: action === 'approved' ? 'Withdrawal approved' : 'Withdrawal rejected' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Withdrawal Approval Error:', error);
    res.status(500).json({ error: 'Failed to process withdrawal' });
  }
};

/**
 * List all deposit requests for admin review
 */
exports.getDepositRequests = async (req, res) => {
  try {
    const { data: deposits, error } = await db
      .table('deposit_requests')
      .select(`
        *,
        user:user_id (name, email, role)
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(deposits);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch deposit requests' });
  }
};

/**
 * List all withdrawal requests for admin review
 */
exports.getWithdrawalRequests = async (req, res) => {
  try {
    const { data: withdrawals, error } = await db
      .table('withdrawal_requests')
      .select(`
        *,
        user:user_id (name, email, role)
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(withdrawals);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch withdrawal requests' });
  }
};

/**
 * Transaction Monitoring — all platform transactions
 */
exports.getAllTransactions = async (req, res) => {
  try {
    const { data: transactions, error } = await db
      .table('transactions')
      .select(`
        *,
        user:user_id (name, email)
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(transactions);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
};

exports.triggerDailyIncome = async (req, res) => {
  try {
    const { runDailyIncomeDistribution } = require('../jobs/dailyIncome');
    const result = await runDailyIncomeDistribution();
    
    if (result.success) {
      res.json({ message: `Successfully distributed income to ${result.creditedCount} users.` });
    } else {
      res.status(400).json({ error: result.message || result.error });
    }
  } catch (error) {
    res.status(500).json({ error: 'Failed to trigger income distribution' });
  }
};

/**
 * Soft Delete User while preserving lifetime financial accounting
 * Only Super Admin can do this
 */
exports.deleteUser = async (req, res) => {
  const { userId } = req.params;
  const adminId = req.user.id;

  if (userId === adminId) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }

  try {
    await db.transaction(async tx => {
      const target = await tx.firstForUpdate('profiles', { id: userId });
      if (!target) {
        const err = new Error('User not found');
        err.status = 404;
        throw err;
      }
      if (target.role === 'superadmin') {
        const err = new Error('Cannot delete a superadmin account');
        err.status = 403;
        throw err;
      }

      await tx.update('wallets', { user_id: userId }, { balance: 0, updated_at: new Date() });
      await tx.update('profiles', { id: userId }, {
        status: 'deleted',
        wealth_buddy_status: 'inactive',
        parent_id: null,
        updated_at: new Date()
      });

      const authAccount = await tx.firstForUpdate('auth_users', { id: userId });
      if (authAccount) {
        await tx.update('auth_users', { id: userId }, {
          token_version: Number(authAccount.token_version || 0) + 1,
          updated_at: new Date()
        });
      }

      const now = new Date();
      await tx.update('deposit_requests', { user_id: userId, status: 'pending' }, { status: 'rejected', reviewed_by: adminId, reviewed_at: now });
      await tx.update('withdrawal_requests', { user_id: userId, status: 'pending' }, { status: 'rejected', reviewed_by: adminId, reviewed_at: now });
      await tx.update('wealth_buddy_requests', { user_id: userId, status: 'pending' }, { status: 'rejected', reviewed_by: adminId, reviewed_at: now });
    });

    invalidateProfileCache(userId);
    res.json({ message: 'User account soft-deleted securely. Lifetime financial data preserved for accounting.' });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Delete User Error:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
};

/**
 * Approve or Reject User KYC
 */
exports.updateKycStatus = async (req, res) => {
  const { userId, action, reason } = req.body;
  if (!userId || !action) {
    return res.status(400).json({ error: 'Missing userId or action' });
  }
  
  if (action === 'rejected' && (!reason || reason.trim() === '')) {
    return res.status(400).json({ error: 'A rejection reason is required.' });
  }

  if (!['approved', 'rejected'].includes(action)) {
    return res.status(400).json({ error: 'Invalid action' });
  }

  try {
    const { data: updatedUser, error: updateError } = await db
      .table('profiles')
      .update({
        kyc_status: action,
        kyc_rejection_reason: action === 'rejected' ? reason : null,
        updated_at: new Date()
      })
      .eq('id', userId)
      .select()
      .single();

    if (updateError) throw updateError;
    invalidateProfileCache(userId);
    res.json({ message: `KYC ${action} successfully`, user: updatedUser });
  } catch (err) {
    console.error('Update KYC error:', err);
    res.status(500).json({ error: err.message || 'Failed to update KYC status' });
  }
};

/**
 * List all wealth buddy requests for admin review
 */
exports.getWealthBuddyRequests = async (req, res) => {
  // Prevent caching
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  try {
    const { data: requests, error } = await db
      .table('wealth_buddy_requests')
      .select(`
        *,
        user:user_id (name, email, role)
      `)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(requests);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch wealth buddy requests' });
  }
};

/**
 * Approve or Reject Wealth Buddy Request (atomic transaction)
 */
exports.approveWealthBuddy = async (req, res) => {
  const { requestId, action, reason } = req.body || {};
  const adminId = req.user.id;

  if (!requestId || !['approved', 'rejected'].includes(action)) {
    return res.status(400).json({ error: 'Valid requestId and action ("approved" or "rejected") are required' });
  }

  try {
    const memberUserId = await db.transaction(async tx => {
      const request = await tx.firstForUpdate('wealth_buddy_requests', { id: requestId });
      if (!request) {
        const err = new Error('Wealth buddy request not found');
        err.status = 404;
        throw err;
      }
      if (request.status !== 'pending') {
        const err = new Error('Request already processed');
        err.status = 400;
        throw err;
      }

      if (action === 'approved') {
        const memberWallet = await tx.firstForUpdate('wallets', { user_id: request.user_id });
        const adminWallet = await tx.firstForUpdate('wallets', { user_id: adminId });

        if (!memberWallet) throw new Error('Member wallet not found');
        if (!adminWallet) throw new Error('Admin wallet not found');

        const feeAmount = roundCurrency(request.amount);
        if (Number(memberWallet.balance) < feeAmount) {
          const err = new Error('Insufficient wallet balance');
          err.status = 400;
          throw err;
        }

        const now = new Date();
        await tx.update('wealth_buddy_requests', { id: requestId }, {
          status: 'approved',
          reviewed_by: adminId,
          reviewed_at: now
        });

        await tx.update('wallets', { user_id: request.user_id }, {
          balance: roundCurrency(Number(memberWallet.balance) - feeAmount),
          total_debits: roundCurrency(Number(memberWallet.total_debits || 0) + feeAmount),
          updated_at: now
        });

        await tx.update('wallets', { user_id: adminId }, {
          balance: roundCurrency(Number(adminWallet.balance) + feeAmount),
          total_credits: roundCurrency(Number(adminWallet.total_credits || 0) + feeAmount),
          updated_at: now
        });

        await tx.insert('transactions', {
          user_id: adminId,
          type: 'credit',
          amount: feeAmount,
          description: `Wealth Buddy activation fee collected from request ${requestId}`,
          reference_id: requestId,
          status: 'completed'
        });

        await tx.insert('transactions', {
          user_id: request.user_id,
          type: 'debit',
          amount: feeAmount,
          description: 'Wealth Buddy activation fee',
          reference_id: requestId,
          status: 'completed'
        });

        await tx.update('profiles', { id: request.user_id }, {
          wealth_buddy_status: 'active',
          wealth_buddy_activated_at: now,
          updated_at: now
        });
      } else {
        const now = new Date();
        const cleanReason = String(reason || '').trim().slice(0, 500) || 'Information is incorrect';
        await tx.update('wealth_buddy_requests', { id: requestId }, {
          status: 'rejected',
          reviewed_by: adminId,
          reviewed_at: now,
          rejection_reason: cleanReason
        });

        await tx.update('profiles', { id: request.user_id }, {
          wealth_buddy_status: 'inactive',
          updated_at: now
        });

        await tx.insert('transactions', {
          user_id: request.user_id,
          type: 'debit',
          amount: 0,
          description: `Wealth Buddy request rejected: ${cleanReason}`,
          reference_id: requestId,
          status: 'completed'
        });
      }

      return request.user_id;
    });

    invalidateProfileCache(memberUserId);
    res.json({
      message: action === 'approved' ? 'Wealth Buddy activated and wallet updated' : 'Wealth Buddy request rejected'
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Wealth Buddy Approval Error:', error);
    res.status(500).json({ error: 'Failed to process wealth buddy request' });
  }
};

/**
 * Bulk Deactivate Wealth Buddy by activation month
 * Body: { month (1-12), day (optional), year, dryRun (boolean) }
 */
exports.bulkDeactivateWealthBuddy = async (req, res) => {
  try {
    const { month, day, year, dryRun } = req.body || {};
    const m = Number(month);
    const y = Number(year);
    const d = day !== undefined && day !== null && day !== '' ? Number(day) : null;

    if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2020 || y > 2100) {
      return res.status(400).json({ error: 'Valid month (1-12) and year (2020-2100) are required.' });
    }
    if (d !== null && (!Number.isInteger(d) || d < 1 || d > 31)) {
      return res.status(400).json({ error: 'Day must be between 1 and 31.' });
    }

    const cutoffDay = d || new Date(y, m, 0).getDate();
    const cutoffDate = new Date(y, m - 1, cutoffDay, 23, 59, 59, 999);
    const cutoffISO = cutoffDate.toISOString();

    const { data: targets, error: fetchErr } = await db
      .table('profiles')
      .select('id, name, email, wealth_buddy_activated_at')
      .eq('wealth_buddy_status', 'active')
      .lte('wealth_buddy_activated_at', cutoffISO)
      .neq('role', 'superadmin');

    if (fetchErr) throw fetchErr;

    const count = targets ? targets.length : 0;

    if (dryRun) {
      return res.json({
        count,
        members: (targets || []).map(t => ({ name: t.name, email: t.email, activatedAt: t.wealth_buddy_activated_at }))
      });
    }

    if (count === 0) {
      return res.json({ deactivatedCount: 0, message: 'No active Wealth Buddy members found for the selected period.' });
    }

    const monthLabel = new Date(0, m - 1).toLocaleString('default', { month: 'long' });
    await db.transaction(async tx => {
      const now = new Date();
      for (const t of targets) {
        await tx.update('profiles', { id: t.id }, {
          wealth_buddy_status: 'inactive',
          updated_at: now
        });
        await tx.insert('transactions', {
          user_id: t.id,
          type: 'debit',
          amount: 0,
          description: `Wealth Buddy deactivated by admin (monthly reset — ${monthLabel} ${y})`,
          status: 'completed'
        });
      }
    });

    return res.json({
      deactivatedCount: count,
      message: `${count} member(s) successfully deactivated.`
    });
  } catch (error) {
    console.error('Bulk Deactivate Wealth Buddy Error:', error);
    res.status(500).json({ error: 'Failed to bulk deactivate Wealth Buddy.' });
  }
};
