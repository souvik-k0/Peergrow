const cron = require('node-cron');
const db = require('../config/database');

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

/**
 * Returns true if userRole is eligible for income given the target_group setting.
 */
function isEligible(userRole, targetGroup) {
  switch (targetGroup) {
    case 'l1':          return userRole === 'member';
    case 'l2':          return userRole === 'submember';
    case 'independent': return ['independent', 'ind_member'].includes(userRole);
    case 'members':     return ['member', 'submember'].includes(userRole);
    case 'all':         return ['member', 'submember', 'independent', 'ind_member'].includes(userRole);
    default:            return false;
  }
}

/**
 * creditNewMemberIncome — Day-1 bonus is disabled.
 * Income starts from the next midnight cron run AFTER Wealth Buddy is approved.
 * This stub is kept so the import in authController.js doesn't break.
 */
const creditNewMemberIncome = async (userId, userRole) => {
  // No-op: Income only starts from the next cron cycle after Wealth Buddy activation.
  return;
};

// ─────────────────────────────────────────────
// Full distribution run (cron + manual trigger)
// ─────────────────────────────────────────────

let isDistributionRunning = false;

/**
 * Distributes daily income to all eligible active users.
 * Skips users who already received income today.
 * Called by the cron job at midnight AND by the admin "Run Now" button.
 */
const runDailyIncomeDistribution = async () => {
  if (isDistributionRunning) {
    return { success: false, message: 'Daily income distribution is already running' };
  }
  isDistributionRunning = true;
  console.log(`[DailyIncome] Distribution started at ${new Date().toISOString()}`);

  try {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

    const outcome = await db.transaction(async tx => {
      // 1. Fetch settings inside transaction
      const settings = await tx.first('daily_income_settings', {});
      if (!settings || !settings.is_enabled) {
        return { success: false, message: 'Daily income is disabled' };
      }

      const amount = Math.round(Number(settings.amount) * 100) / 100;
      if (!Number.isFinite(amount) || amount <= 0) {
        console.log('[DailyIncome] Invalid amount:', settings.amount);
        return { success: false, message: 'Invalid amount in settings' };
      }

      const targetGroup = settings.target_group || 'all';

      // 2. Fetch eligible active users with active Wealth Buddy
      const activeMembers = await tx.find('profiles', {
        status: 'active',
        wealth_buddy_status: 'active'
      });

      const users = activeMembers.filter(
        u => u.role !== 'superadmin' && isEligible(u.role, targetGroup)
      );

      if (users.length === 0) {
        await tx.update('daily_income_settings', { id: settings.id }, { last_run_date: today, updated_at: new Date() });
        return { success: true, creditedCount: 0, skippedCount: 0 };
      }

      // 3. Deduplicate against already-credited transactions for today
      const todayDescription = `Daily income for ${today}`;
      const existingToday = await tx.find('transactions', {
        type: 'daily_income',
        description: todayDescription
      });
      const alreadyCreditedSet = new Set(existingToday.map(t => t.user_id));

      let creditedCount = 0;
      let skippedCount = 0;

      for (const user of users) {
        if (alreadyCreditedSet.has(user.id)) {
          skippedCount++;
          continue;
        }

        const wallet = await tx.firstForUpdate('wallets', { user_id: user.id });
        if (!wallet) {
          console.warn(`[DailyIncome] No wallet for user ${user.id}, skipping.`);
          skippedCount++;
          continue;
        }

        await tx.update('wallets', { user_id: user.id }, {
          balance: Math.round((Number(wallet.balance) + amount) * 100) / 100,
          total_credits: Math.round((Number(wallet.total_credits) + amount) * 100) / 100,
          updated_at: new Date()
        });

        await tx.insert('transactions', {
          user_id: user.id,
          type: 'daily_income',
          amount,
          description: todayDescription,
          status: 'completed'
        });

        creditedCount++;
      }

      await tx.update('daily_income_settings', { id: settings.id }, {
        last_run_date: today,
        updated_at: new Date()
      });

      return { success: true, creditedCount, skippedCount };
    });

    if (outcome.success) {
      console.log(`[DailyIncome] Done. Credited: ${outcome.creditedCount}, Skipped: ${outcome.skippedCount}.`);
    }
    return outcome;
  } catch (error) {
    console.error('[DailyIncome] Critical error:', error.message);
    return { success: false, error: error.message };
  } finally {
    isDistributionRunning = false;
  }
};

// ─────────────────────────────────────────────
// Cron initializer (midnight IST every day)
// ─────────────────────────────────────────────
const initDailyIncomeJob = () => {
  cron.schedule('0 0 * * *', async () => {
    console.log('[DailyIncome] Cron triggered.');
    await runDailyIncomeDistribution();
  }, { timezone: 'Asia/Kolkata' });
  console.log('[DailyIncome] Cron job scheduled for midnight IST daily.');
};

module.exports = { initDailyIncomeJob, runDailyIncomeDistribution, creditNewMemberIncome };
