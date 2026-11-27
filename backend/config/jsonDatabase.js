const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TABLES = [
  'auth_users', 'profiles', 'wallets', 'transactions', 'deposit_requests',
  'withdrawal_requests', 'wealth_buddy_requests', 'daily_income_settings', 'invites'
];
const filePath = process.env.JSON_DB_PATH || path.join(__dirname, '../data/database.json');
const relations = {
  profiles: {
    wallets: ['wallets', 'id', 'user_id'],
    parent: ['profiles', 'parent_id', 'id'],
    owner: ['profiles', 'owner_id', 'id'],
    user: ['profiles', 'user_id', 'id']
  },
  deposit_requests: { user: ['profiles', 'user_id', 'id'] },
  withdrawal_requests: { user: ['profiles', 'user_id', 'id'] },
  transactions: { user: ['profiles', 'user_id', 'id'] },
  wealth_buddy_requests: { user: ['profiles', 'user_id', 'id'] },
  invites: { owner: ['profiles', 'owner_id', 'id'] }
};

let state;
let writeQueue = Promise.resolve();
let initialization;

function emptyDatabase() {
  return {
    auth_users: [], profiles: [], wallets: [], transactions: [], deposit_requests: [],
    withdrawal_requests: [], wealth_buddy_requests: [],
    daily_income_settings: [{
      id: crypto.randomUUID(), is_enabled: true, amount: 10, target_group: 'all',
      last_run_date: null, updated_at: new Date().toISOString()
    }],
    invites: []
  };
}

function clone(value) { return structuredClone(value); }

async function persist(nextState) {
  const directory = path.dirname(filePath);
  await fs.promises.mkdir(directory, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.promises.writeFile(tempPath, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');
  await fs.promises.rename(tempPath, filePath);
}

async function init() {
  if (initialization) return initialization;
  initialization = (async () => {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    try {
      const parsed = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
      state = emptyDatabase();
      for (const table of TABLES) if (Array.isArray(parsed[table])) state[table] = parsed[table];
      if (!state.daily_income_settings.length) state.daily_income_settings = emptyDatabase().daily_income_settings;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not read local JSON database: ${error.message}`);
      state = emptyDatabase();
      await persist(state);
    }
  })();
  return initialization;
}

function tableState(dbState, table) {
  if (!TABLES.includes(table)) throw new Error(`Unknown local database table: ${table}`);
  return dbState[table];
}

function matchesCriteria(row, criteria) {
  if (typeof criteria === 'function') return criteria(row);
  return Object.entries(criteria || {}).every(([key, value]) => String(row[key]) === String(value));
}

function normalizeRecordDates(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}

function makeTransaction(dbState) {
  return {
    find(table, criteria = {}) { return tableState(dbState, table).filter(row => matchesCriteria(row, criteria)).map(clone); },
    first(table, criteria = {}) { const found = tableState(dbState, table).find(row => matchesCriteria(row, criteria)); return found ? clone(found) : null; },
    firstForUpdate(table, criteria = {}) { const found = tableState(dbState, table).find(row => matchesCriteria(row, criteria)); return found ? clone(found) : null; },
    insert(table, row) {
      const rows = tableState(dbState, table);
      const now = new Date().toISOString();
      const record = normalizeRecordDates({ ...row });
      if (['profiles', 'auth_users', 'wallets', 'transactions', 'deposit_requests', 'withdrawal_requests', 'wealth_buddy_requests', 'daily_income_settings', 'invites'].includes(table)) record.id ||= crypto.randomUUID();
      if (!Object.prototype.hasOwnProperty.call(record, 'created_at')) record.created_at = now;
      if (['profiles', 'wallets', 'auth_users', 'daily_income_settings'].includes(table) && !Object.prototype.hasOwnProperty.call(record, 'updated_at')) record.updated_at = now;
      rows.push(record);
      return clone(record);
    },
    update(table, criteria, changes) {
      let count = 0;
      const normalizedChanges = normalizeRecordDates(changes);
      for (const row of tableState(dbState, table)) {
        if (matchesCriteria(row, criteria)) { Object.assign(row, normalizedChanges); count++; }
      }
      return count;
    },
    delete(table, predicate) {
      const rows = tableState(dbState, table);
      const kept = typeof predicate === 'function'
        ? rows.filter(row => !predicate(row))
        : rows.filter(row => !matchesCriteria(row, predicate));
      dbState[table] = kept;
      return rows.length - kept.length;
    }
  };
}

async function read(callback) {
  await init();
  await writeQueue;
  return callback(state);
}

async function transaction(callback) {
  await init();
  const operation = writeQueue.then(async () => {
    const working = clone(state);
    const result = await callback(makeTransaction(working));
    await persist(working);
    state = working;
    return result;
  });
  writeQueue = operation.catch(() => undefined);
  return operation;
}

function splitSelect(select) {
  const parts = [];
  let depth = 0, start = 0;
  for (let index = 0; index < select.length; index++) {
    if (select[index] === '(') depth++;
    else if (select[index] === ')') depth--;
    else if (select[index] === ',' && depth === 0) { parts.push(select.slice(start, index).trim()); start = index + 1; }
  }
  parts.push(select.slice(start).trim());
  return parts.filter(Boolean);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function toComparable(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return ms;
  }
  return value;
}

function compare(left, operator, right) {
  if (operator === 'IN') return Array.isArray(right) && right.some(value => String(value) === String(left));
  if (left == null || right == null) return operator === '=' ? left == null && right == null : operator === '<>' ? left != null || right != null : false;
  const a = toComparable(left);
  const b = toComparable(right);
  if (operator === '=') return String(a) === String(b);
  if (operator === '<>') return String(a) !== String(b);
  if (operator === '>') return a > b;
  if (operator === '>=') return a >= b;
  if (operator === '<') return a < b;
  if (operator === '<=') return a <= b;
  return false;
}

class Query {
  constructor(table) {
    if (!TABLES.includes(table)) throw new Error(`Unknown local database table: ${table}`);
    this.tableName = table;
    this.action = 'select';
    this.values = null;
    this.columns = '*';
    this.filters = [];
    this.sorts = [];
    this.maxRows = null;
    this.mode = 'many';
    this.head = false;
    this.countRequested = false;
    this.conflictKey = null;
    this.returning = false;
  }
  select(columns = '*', options = {}) { this.columns = typeof columns === 'string' ? columns : '*'; this.head = !!options.head; this.countRequested = options.count === 'exact'; this.returning = true; return this; }
  insert(values) { this.action = 'insert'; this.values = values; return this; }
  upsert(values, options = {}) { this.action = 'upsert'; this.values = values; this.conflictKey = options.onConflict || 'id'; return this; }
  update(values) { this.action = 'update'; this.values = values; return this; }
  delete() { this.action = 'delete'; return this; }
  eq(key, value) { this.filters.push([key, '=', value]); return this; }
  neq(key, value) { this.filters.push([key, '<>', value]); return this; }
  gt(key, value) { this.filters.push([key, '>', value]); return this; }
  gte(key, value) { this.filters.push([key, '>=', value]); return this; }
  lt(key, value) { this.filters.push([key, '<', value]); return this; }
  lte(key, value) { this.filters.push([key, '<=', value]); return this; }
  in(key, values) { this.filters.push([key, 'IN', values]); return this; }
  order(key, options = {}) { this.sorts.push([key, options.ascending === false ? -1 : 1]); return this; }
  limit(value) { this.maxRows = Math.max(0, Number(value)); return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  then(resolve, reject) { return this.execute().then(resolve, reject); }

  matches(row) { return this.filters.every(([key, operator, value]) => compare(row[key], operator, value)); }

  project(baseRow, dbState) {
    const parts = splitSelect(this.columns.replace(/\s+/g, ' '));
    const output = {};
    for (const part of parts) {
      const match = part.match(/^(?:(\w+)\s*:\s*(\w+)|(\w+))\s*\((.*)\)$/);
      if (!match) {
        if (part === '*') Object.assign(output, clone(baseRow));
        else output[part] = baseRow[part];
        continue;
      }
      const alias = match[1] || match[3];
      const relationName = match[1] ? match[2] : match[3];
      const relation = relations[this.tableName]?.[alias] || relations[this.tableName]?.[relationName];
      if (!relation) throw new Error(`Unknown relation ${this.tableName}.${relationName}`);
      const [relatedTable, localKey, foreignKey] = relation;
      const related = tableState(dbState, relatedTable).find(item => String(item[foreignKey]) === String(baseRow[localKey]));
      if (!related) { output[alias] = null; continue; }
      const relatedColumns = splitSelect(match[4]);
      output[alias] = relatedColumns.includes('*') ? clone(related) : Object.fromEntries(relatedColumns.map(column => [column, related[column]]));
    }
    return output;
  }

  async execute() {
    try {
      if (this.action === 'select') return await this.runSelect();
      const result = await transaction(tx => {
        const rows = Array.isArray(this.values) ? this.values : [this.values || {}];
        if (this.action === 'delete') return { count: tx.delete(this.tableName, row => this.matches(row)), ids: [] };
        if (this.action === 'update') return { count: tx.update(this.tableName, row => this.matches(row), clone(rows[0])), ids: [] };
        const ids = [];
        let count = 0;
        for (const input of rows) {
          const row = clone(input);
          if (this.action === 'upsert') {
            const existing = tx.first(this.tableName, candidate => compare(candidate[this.conflictKey], '=', row[this.conflictKey]));
            if (existing) {
              const changes = { ...row }; delete changes.id;
              Object.assign(existing, changes);
              ids.push(existing.id);
              count++;
              continue;
            }
          }
          const inserted = tx.insert(this.tableName, row);
          ids.push(inserted.id);
          count++;
        }
        return { count, ids };
      });
      if (this.action === 'delete') return { data: null, error: null, count: result.count };
      if (!this.returning || this.head) return { data: null, error: null, count: result.count };
      const readQuery = new Query(this.tableName);
      readQuery.columns = this.columns;
      readQuery.filters = this.action === 'update' ? this.filters : [['id', '=', result.ids[0]]];
      readQuery.mode = this.mode;
      const selected = await readQuery.runSelect();
      selected.count = result.count;
      return selected;
    } catch (error) { return { data: null, error, count: null }; }
  }

  async runSelect() {
    return read(dbState => {
      let rows = tableState(dbState, this.tableName).filter(row => this.matches(row));
      const count = rows.length;
      for (const [key, direction] of this.sorts) rows = rows.slice().sort((a, b) => {
        if (a[key] == null) return b[key] == null ? 0 : -direction;
        if (b[key] == null) return direction;
        return (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * direction;
      });
      if (this.maxRows !== null) rows = rows.slice(0, this.maxRows);
      if (this.head && this.countRequested) return { data: null, error: null, count };
      const data = rows.map(row => this.project(row, dbState));
      if (this.mode === 'single') return { data: data[0] || null, error: data.length === 1 ? null : new Error(data.length ? 'Expected one row' : 'Row not found'), count: null };
      if (this.mode === 'maybe') return { data: data[0] || null, error: data.length > 1 ? new Error('Expected at most one row') : null, count: null };
      return { data, error: null, count: null };
    });
  }
}

module.exports = {
  table: table => new Query(table),
  read,
  transaction,
  first: (table, criteria) => read(data => makeTransaction(data).first(table, criteria)),
  update: (table, criteria, changes) => transaction(tx => tx.update(table, criteria, changes)),
  insert: (table, row) => transaction(tx => tx.insert(table, row)),
  async checkDatabase() { await init(); await writeQueue; return true; },
  get filePath() { return filePath; }
};
