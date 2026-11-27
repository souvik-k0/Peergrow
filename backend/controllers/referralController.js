const db = require('../config/database');

/**
 * Get Referral Tree for the current user
 */
exports.getReferralTree = async (req, res) => {
  const userId = req.user.id;

  try {
    // 1. Get all users who have this user as parent
    const { data: referrals, error } = await db
      .table('profiles')
      .select('id, name, email, phone, role, status, created_at')
      .eq('parent_id', userId);

    if (error) throw error;

    res.json({
      count: referrals.length,
      referrals: referrals
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch referral tree' });
  }
};

/**
 * Get Referral stats for a member
 */
exports.getReferralStats = async (req, res) => {
  const userId = req.user.id;

  try {
    const { count, error } = await db
      .table('profiles')
      .select('*', { count: 'exact', head: true })
      .eq('parent_id', userId);

    if (error) throw error;

    const { data: profile } = await db
      .table('profiles')
      .select('referral_code')
      .eq('id', userId)
      .single();

    res.json({
      referralCode: profile ? profile.referral_code : null,
      totalReferrals: count || 0
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch referral stats' });
  }
};
