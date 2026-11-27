const requestedMode = String(process.env.DATABASE_MODE || '').toLowerCase();
if (requestedMode && !['json', 'mysql'].includes(requestedMode)) throw new Error('DATABASE_MODE must be either "json" or "mysql".');
const mode = process.env.NODE_ENV === 'production' || requestedMode === 'mysql' ? 'mysql' : 'json';

const database = require(mode === 'mysql' ? './mysqlDatabase' : './jsonDatabase');
module.exports = { ...database, mode };
