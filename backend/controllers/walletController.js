const db = require('../config/database');

const roundCurrency = value => Math.round(Number(value) * 100) / 100;

/**
 * Handle Deposit Request (with file upload)
 */
exports.createDepositRequest = async (req, res) => {
  const { amount, paymentMethod, transactionId } = req.body || {};
  const userId = req.user.id;
  const file = req.file;

  const cleanMethod = String(paymentMethod || '').trim();
  const cleanTxId = String(transactionId || '').trim();
  const parsedAmount = roundCurrency(amount);

  if (!cleanMethod || !cleanTxId || cleanMethod.length > 64 || cleanTxId.length > 255) {
    return res.status(400).json({ error: 'Incomplete or invalid deposit details' });
  }

  if (!Number.isFinite(parsedAmount) || parsedAmount < 50 || parsedAmount > 1000000) {
    return res.status(400).json({ error: 'Deposit amount must be between $50.00 and $1,000,000.00' });
  }

  try {
    // KYC Validation
    const { data: profile } = await db
      .table('profiles')
      .select('kyc_status')
      .eq('id', userId)
      .single();

    if (!profile || profile.kyc_status !== 'approved') {
      return res.status(403).json({ error: 'Deposit failed: You must complete your profile and have your Govt ID approved by an admin before depositing funds.' });
    }

    let localFileUrl = null;
    if (file) {
      localFileUrl = `/uploads/deposits/${file.filename}`;
    }

    const { data, error } = await db
      .table('deposit_requests')
      .insert({
        user_id: userId,
        amount: parsedAmount,
        payment_method: cleanMethod,
        transaction_id: cleanTxId,
        proof_url: localFileUrl,
        status: 'pending'
      })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ message: 'Deposit request submitted successfully', data });
  } catch (error) {
    res.status(500).json({ error: 'Failed to submit deposit request' });
  }
};

/**
 * Handle Withdrawal Request
 */
exports.createWithdrawalRequest = async (req, res) => {
  const { amount } = req.body || {};
  const userId = req.user.id;
  const requestedAmount = roundCurrency(amount);

  if (!Number.isFinite(requestedAmount) || requestedAmount < 20 || requestedAmount > 1000000) {
    return res.status(400).json({ error: 'Minimum withdrawal amount is $20.00' });
  }

  try {
    const created = await db.transaction(async tx => {
      const wallet = await tx.firstForUpdate('wallets', { user_id: userId });
      if (!wallet) {
        const err = new Error('Your digital wallet was not found. Please contact support.');
        err.status = 404;
        throw err;
      }

      const pendingWithdrawals = await tx.find('withdrawal_requests', { user_id: userId, status: 'pending' });
      const pendingBuddy = await tx.find('wealth_buddy_requests', { user_id: userId, status: 'pending' });
      const reservedAmount =
        pendingWithdrawals.reduce((sum, w) => sum + Number(w.amount || 0), 0) +
        pendingBuddy.reduce((sum, b) => sum + Number(b.amount || 0), 0);

      const availableBalance = roundCurrency(Number(wallet.balance) - reservedAmount);
      if (availableBalance < requestedAmount) {
        const err = new Error(`Insufficient available balance. Available: $${Math.max(0, availableBalance).toFixed(2)}`);
        err.status = 400;
        throw err;
      }

      const fee = roundCurrency(requestedAmount * 0.10);
      const netAmount = roundCurrency(requestedAmount - fee);

      return tx.insert('withdrawal_requests', {
        user_id: userId,
        amount: requestedAmount,
        fee,
        net_amount: netAmount,
        status: 'pending'
      });
    });

    res.status(201).json({ message: 'Withdrawal request submitted', data: created });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Critical Withdrawal Processing Failure:', error);
    res.status(500).json({
      error: 'Failed to process withdrawal request'
    });
  }
};

/**
 * Get Own Wallet and Balance
 */
exports.getWallet = async (req, res) => {
  try {
    let { data, error } = await db
      .table('wallets')
      .select('*')
      .eq('user_id', req.user.id)
      .maybeSingle(); // Use maybeSingle to handle 'not found' gracefully

    if (error) throw error;

    if (!data) {
        return res.status(404).json({ error: 'Wallet not found' });
    }

    res.json(data);
  } catch (error) {
    console.error('Get Wallet Error:', error);
    res.status(500).json({ error: 'Failed to fetch or initialize wallet info' });
  }
};

/**
 * Get Own Transactions
 */
exports.getTransactions = async (req, res) => {
  try {
    const { data, error } = await db
      .table('transactions')
      .select('*')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
};
/**
 * Get Own Deposit Requests (History)
 */
exports.getOwnDeposits = async (req, res) => {
  try {
    const { data, error } = await db
      .table('deposit_requests')
      .select('*')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch deposit history' });
  }
};

/**
 * Handle Wealth Buddy Request
 */
exports.requestWealthBuddy = async (req, res) => {
  const userId = req.user.id;
  const amount = 50.00;

  try {
    const data = await db.transaction(async tx => {
      const profile = await tx.firstForUpdate('profiles', { id: userId });
      if (!profile) {
        const err = new Error('User profile not found');
        err.status = 404;
        throw err;
      }
      if (profile.wealth_buddy_status === 'active') {
        const err = new Error('Wealth Buddy is already active.');
        err.status = 400;
        throw err;
      }

      const existingRequest = await tx.first('wealth_buddy_requests', { user_id: userId, status: 'pending' });
      if (existingRequest) {
        const err = new Error('A Wealth Buddy request is already pending approval.');
        err.status = 400;
        throw err;
      }

      const wallet = await tx.firstForUpdate('wallets', { user_id: userId });
      if (!wallet) {
        const err = new Error('Your digital wallet was not found.');
        err.status = 404;
        throw err;
      }

      const pendingWithdrawals = await tx.find('withdrawal_requests', { user_id: userId, status: 'pending' });
      const reserved = pendingWithdrawals.reduce((sum, w) => sum + Number(w.amount || 0), 0);
      const availableBalance = roundCurrency(Number(wallet.balance) - reserved);

      if (availableBalance < amount) {
        const err = new Error(`Insufficient available balance. Available: $${Math.max(0, availableBalance).toFixed(2)}. $50 is required.`);
        err.status = 400;
        throw err;
      }

      const request = await tx.insert('wealth_buddy_requests', {
        user_id: userId,
        amount,
        status: 'pending'
      });

      await tx.update('profiles', { id: userId }, {
        wealth_buddy_status: 'pending',
        updated_at: new Date()
      });

      return request;
    });

    res.status(201).json({ message: 'Wealth Buddy request submitted. Pending admin approval.', data });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('Wealth Buddy Request Error:', error);
    res.status(500).json({ error: 'Failed to process Wealth Buddy request' });
  }
};

/**
 * Get Own Wealth Buddy Status (for UI polling if needed)
 */
exports.getWealthBuddyStatus = async (req, res) => {
  try {
    const { data, error } = await db
      .table('profiles')
      .select('wealth_buddy_status')
      .eq('id', req.user.id)
      .single();
    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message || 'Failed to fetch wealth buddy status' });
  }
};

