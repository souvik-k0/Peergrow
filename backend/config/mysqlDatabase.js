const mysql = require('mysql2/promise');
const crypto = require('crypto');

const TABLES = new Set(['auth_users','profiles','wallets','transactions','deposit_requests','withdrawal_requests','wealth_buddy_requests','daily_income_settings','invites']);
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
  queueLimit: 0,
  timezone: 'Z',
  charset: 'utf8mb4',
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
  decimalNumbers: true
});

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const normalizeParam = value => {
  if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return value === undefined ? null : value;
};

const identifier = value => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error('Invalid database identifier');
  return `\`${value}\``;
};
const checkTable = table => { if (!TABLES.has(table)) throw new Error(`Unknown database table: ${table}`); return identifier(table); };
const relations = {
  profiles: { wallets: ['wallets','id','user_id'], parent: ['profiles','parent_id','id'], owner: ['profiles','owner_id','id'], user: ['profiles','user_id','id'] },
  deposit_requests: { user: ['profiles','user_id','id'] },
  withdrawal_requests: { user: ['profiles','user_id','id'] },
  transactions: { user: ['profiles','user_id','id'] },
  wealth_buddy_requests: { user: ['profiles','user_id','id'] },
  invites: { owner: ['profiles','owner_id','id'] }
};

function splitSelect(select) {
  const items = [];
  let depth = 0, start = 0;
  for (let i = 0; i < select.length; i++) {
    if (select[i] === '(') depth++;
    else if (select[i] === ')') depth--;
    else if (select[i] === ',' && depth === 0) { items.push(select.slice(start, i).trim()); start = i + 1; }
  }
  items.push(select.slice(start).trim());
  return items.filter(Boolean);
}

function parseSelect(table, raw) {
  const fields = [], joins = new Map();
  for (const part of splitSelect((raw || '*').replace(/\s+/g, ' '))) {
    const match = part.match(/^(?:(\w+)\s*:\s*(\w+)|(\w+))\s*\((.*)\)$/);
    if (!match) {
      fields.push(part === '*' ? `${identifier(table)}.*` : `${identifier(table)}.${identifier(part)}`);
      continue;
    }
    const alias = match[1] || match[3];
    const relationName = match[1] ? match[2] : match[3];
    const relation = relations[table]?.[alias] || relations[table]?.[relationName];
    if (!relation) throw new Error(`Unknown relation ${table}.${relationName}`);
    const [relatedTable, localKey, foreignKey] = relation;
    joins.set(alias, { table: relatedTable, localKey, foreignKey, alias: `__rel_${alias}`, columns: splitSelect(match[4]) });
  }
  for (const [alias, join] of joins) for (const column of join.columns) {
    fields.push(column === '*' ? `${identifier(join.alias)}.*` : `${identifier(join.alias)}.${identifier(column)} AS ${identifier(`__rel_${alias}__${column}`)}`);
  }
  return { fields: fields.length ? fields.join(', ') : `${identifier(table)}.*`, joins };
}

function criteriaSql(criteria = {}, table = null) {
  const entries = Object.entries(criteria);
  if (!entries.length) return { sql: '', values: [] };
  const qualifier = table ? `${identifier(table)}.` : '';
  return {
    sql: ` WHERE ${entries.map(([key, value]) => value === null ? `${qualifier}${identifier(key)} IS NULL` : `${qualifier}${identifier(key)} = ?`).join(' AND ')}`,
    values: entries.filter(([,value]) => value !== null).map(([,value]) => normalizeParam(value))
  };
}

class Query {
  constructor(table) {
    checkTable(table);
    this.tableName = table;
    this.action = 'select'; this.values = null; this.columns = '*'; this.filters = [];
    this.sorts = []; this.maxRows = null; this.mode = 'many'; this.head = false;
    this.countRequested = false; this.conflictKey = null; this.returning = false;
  }
  select(columns = '*', options = {}) { this.columns = typeof columns === 'string' ? columns : '*'; this.head = !!options.head; this.countRequested = options.count === 'exact'; this.returning = true; return this; }
  insert(values) { this.action = 'insert'; this.values = values; return this; }
  upsert(values, options = {}) { this.action = 'upsert'; this.values = values; this.conflictKey = options.onConflict || 'id'; return this; }
  update(values) { this.action = 'update'; this.values = values; return this; }
  delete() { this.action = 'delete'; return this; }
  eq(key, value) { this.filters.push([key,'=',value]); return this; }
  neq(key, value) { this.filters.push([key,'<>',value]); return this; }
  gt(key, value) { this.filters.push([key,'>',value]); return this; }
  gte(key, value) { this.filters.push([key,'>=',value]); return this; }
  lt(key, value) { this.filters.push([key,'<',value]); return this; }
  lte(key, value) { this.filters.push([key,'<=',value]); return this; }
  in(key, values) { this.filters.push([key,'IN',values]); return this; }
  order(key, options = {}) { this.sorts.push([key, options.ascending === false ? 'DESC' : 'ASC']); return this; }
  limit(value) { this.maxRows = Math.max(0, Number(value)); return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  then(resolve, reject) { return this.execute().then(resolve, reject); }

  whereSql() {
    const parts = [], values = [];
    for (const [key, operator, value] of this.filters) {
      const col = `${identifier(this.tableName)}.${identifier(key)}`;
      if (operator === 'IN') {
        if (!Array.isArray(value) || !value.length) parts.push('1 = 0');
        else { parts.push(`${col} IN (${value.map(() => '?').join(',')})`); values.push(...value.map(normalizeParam)); }
      } else if (value === null) parts.push(`${col} IS ${operator === '<>' ? 'NOT ' : ''}NULL`);
      else { parts.push(`${col} ${operator} ?`); values.push(normalizeParam(value)); }
    }
    return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', values };
  }

  async execute() {
    try {
      const tableSql = checkTable(this.tableName);
      const where = this.whereSql();
      if (this.action === 'select') return await this.runSelect(pool, tableSql, where.sql, where.values);
      if (this.action === 'delete') {
        const [result] = await pool.execute(`DELETE FROM ${tableSql}${where.sql}`, where.values);
        return { data: null, error: null, count: result.affectedRows };
      }
      const inputRows = Array.isArray(this.values) ? this.values : [this.values || {}];
      let result;
      if (this.action === 'insert' || this.action === 'upsert') result = await this.insertRows(pool, inputRows);
      else result = await this.updateRows(pool, inputRows[0], where.sql, where.values);
      if (!this.returning || this.head) return { data: null, error: null, count: result.count };
      const query = new Query(this.tableName);
      query.columns = this.columns;
      query.filters = this.action === 'update' ? this.filters : [['id','=',result.id]];
      query.mode = this.mode;
      const selectedWhere = query.whereSql();
      const selected = await query.runSelect(pool, tableSql, selectedWhere.sql, selectedWhere.values);
      selected.count = result.count;
      return selected;
    } catch (error) { return { data: null, error, count: null }; }
  }

  async insertRows(executor, inputRows) {
    const rows = inputRows.map(row => ({ ...row }));
    for (const row of rows) row.id ||= crypto.randomUUID();
    if (!rows.length) return { id: null, count: 0 };
    const columns = [...new Set(rows.flatMap(Object.keys))];
    const values = [];
    const valuesSql = rows.map(row => `(${columns.map(column => { values.push(normalizeParam(row[column])); return '?'; }).join(',')})`).join(',');
    let sql = `INSERT INTO ${checkTable(this.tableName)} (${columns.map(identifier).join(',')}) VALUES ${valuesSql}`;
    if (this.action === 'upsert') {
      const updates = columns.filter(column => column !== this.conflictKey && column !== 'id');
      if (updates.length) sql += ` ON DUPLICATE KEY UPDATE ${updates.map(column => `${identifier(column)} = VALUES(${identifier(column)})`).join(',')}`;
    }
    const [result] = await executor.execute(sql, values);
    return { id: rows[0].id, count: result.affectedRows };
  }

  async updateRows(executor, values, where, whereValues) {
    const columns = Object.keys(values || {});
    if (!columns.length) return { count: 0 };
    const set = columns.map(column => `${identifier(column)} = ?`).join(',');
    const [result] = await executor.execute(`UPDATE ${checkTable(this.tableName)} SET ${set}${where}`, [...columns.map(column => normalizeParam(values[column])), ...whereValues]);
    return { count: result.affectedRows };
  }

  async runSelect(executor, tableSql, where, values) {
    const parsed = parseSelect(this.tableName, this.columns);
    const joins = [...parsed.joins.values()].map(join => ` LEFT JOIN ${identifier(join.table)} AS ${identifier(join.alias)} ON ${identifier(this.tableName)}.${identifier(join.localKey)} = ${identifier(join.alias)}.${identifier(join.foreignKey)}`).join('');
    if (this.head && this.countRequested) {
      const [rows] = await executor.execute(`SELECT COUNT(*) AS count FROM ${tableSql}${where}`, values);
      return { data: null, error: null, count: rows[0].count };
    }
    const order = this.sorts.length ? ` ORDER BY ${this.sorts.map(([key, direction]) => `${identifier(this.tableName)}.${identifier(key)} ${direction}`).join(',')}` : '';
    const limit = this.maxRows === null ? '' : ` LIMIT ${this.maxRows}`;
    const [rows] = await executor.execute(`SELECT ${parsed.fields} FROM ${tableSql}${joins}${where}${order}${limit}`, values);
    const data = rows.map(row => {
      const output = { ...row };
      for (const [alias, join] of parsed.joins) {
        const relation = {};
        let found = false;
        for (const column of join.columns) {
          if (column === '*') continue;
          const key = `__rel_${alias}__${column}`;
          if (Object.prototype.hasOwnProperty.call(output, key)) { relation[column] = output[key]; found ||= output[key] !== null; delete output[key]; }
        }
        output[alias] = found ? relation : null;
      }
      return output;
    });
    if (this.mode === 'single') return { data: data[0] || null, error: data.length === 1 ? null : new Error(data.length ? 'Expected one row' : 'Row not found'), count: null };
    if (this.mode === 'maybe') return { data: data[0] || null, error: data.length > 1 ? new Error('Expected at most one row') : null, count: null };
    return { data, error: null, count: null };
  }
}

async function find(table, criteria = {}, executor = pool) {
  const clause = criteriaSql(criteria);
  const [rows] = await executor.execute(`SELECT * FROM ${checkTable(table)}${clause.sql}`, clause.values);
  return rows;
}

async function first(table, criteria = {}, executor = pool) {
  const clause = criteriaSql(criteria);
  const [rows] = await executor.execute(`SELECT * FROM ${checkTable(table)}${clause.sql} LIMIT 1`, clause.values);
  return rows[0] || null;
}

async function firstForUpdate(table, criteria = {}, executor = pool) {
  const clause = criteriaSql(criteria);
  const [rows] = await executor.execute(`SELECT * FROM ${checkTable(table)}${clause.sql} LIMIT 1 FOR UPDATE`, clause.values);
  return rows[0] || null;
}

async function insert(table, row, executor = pool) {
  const record = { ...row, id: row.id || crypto.randomUUID() };
  const columns = Object.keys(record);
  await executor.execute(`INSERT INTO ${checkTable(table)} (${columns.map(identifier).join(',')}) VALUES (${columns.map(() => '?').join(',')})`, columns.map(key => normalizeParam(record[key])));
  return record;
}

async function update(table, criteria, changes, executor = pool) {
  const where = criteriaSql(criteria);
  if (!where.sql) throw new Error('Refusing to update a table without criteria.');
  const columns = Object.keys(changes);
  if (!columns.length) return 0;
  const set = columns.map(column => `${identifier(column)} = ?`).join(',');
  const [result] = await executor.execute(`UPDATE ${checkTable(table)} SET ${set}${where.sql}`, [...columns.map(key => normalizeParam(changes[key])), ...where.values]);
  return result.affectedRows;
}

async function remove(table, criteria, executor = pool) {
  const where = criteriaSql(criteria);
  if (!where.sql) throw new Error('Refusing to delete from a table without criteria.');
  const [result] = await executor.execute(`DELETE FROM ${checkTable(table)}${where.sql}`, where.values);
  return result.affectedRows;
}

async function transaction(callback) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const tx = {
      find: (table, criteria) => find(table, criteria, connection),
      first: (table, criteria) => first(table, criteria, connection),
      firstForUpdate: (table, criteria) => firstForUpdate(table, criteria, connection),
      insert: (table, row) => insert(table, row, connection),
      update: (table, criteria, changes) => update(table, criteria, changes, connection),
      delete: (table, criteria) => remove(table, criteria, connection)
    };
    const result = await callback(tx);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

async function initializeSchema() {
  // Schema provisioning is performed once through phpMyAdmin or the MySQL CLI.
  await checkDatabase();
}

async function checkDatabase() { await pool.query('SELECT 1'); return true; }

module.exports = { table: table => new Query(table), find, first, update, insert, delete: remove, transaction, initializeSchema, checkDatabase, pool };
