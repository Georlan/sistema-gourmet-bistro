// KV-compatible storage for the pinned OAuth provider. Never fall back to KV
// after enabling this namespace: that would split revocation and grant state.
const MAINTENANCE_META_KEY = '_meta:maintenance';

export class DurableStore {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS oauth (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires REAL)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth(expires)');
  }
  async get(key, options = {}) {
    const row = this.sql.exec('SELECT value FROM oauth WHERE key = ? AND (expires IS NULL OR expires > ?)',
      key, Date.now() / 1000).toArray()[0];
    if (!row) return null;
    return (typeof options === 'string' ? options : options.type) === 'json' ? JSON.parse(row.value) : row.value;
  }
  async put(key, value, options = {}) {
    const expires = options.expiration ?? (options.expirationTtl === undefined ? null : Date.now() / 1000 + options.expirationTtl);
    this.sql.exec('INSERT OR REPLACE INTO oauth (key, value, expires) VALUES (?, ?, ?)', key, value, expires);
    if (expires !== null && !(await this.storage.getAlarm())) await this.storage.setAlarm(Date.now() + 60_000);
  }
  async putBatch(entries, hookPerEntry = null) {
    let minExpires = null;
    this.storage.transactionSync(() => {
      for (const item of entries) {
        const expires = item.expiration ?? null;
        if (hookPerEntry) hookPerEntry(item);
        this.sql.exec(
          'INSERT OR REPLACE INTO oauth (key, value, expires) VALUES (?, ?, ?)',
          item.key,
          item.value,
          expires,
        );
        if (expires !== null) {
          minExpires = minExpires === null ? expires : Math.min(minExpires, expires);
        }
      }
    });
    if (minExpires !== null && !(await this.storage.getAlarm())) {
      await this.storage.setAlarm(Math.max(Date.now() + 60_000, minExpires * 1000));
    }
  }
  async getMaintenanceMode() {
    return (await this.get(MAINTENANCE_META_KEY, { type: 'json' })) || { enabled: false, reason: null, updatedAt: null };
  }
  async setMaintenanceMode(enabled, reason = 'migration_window') {
    const state = {
      enabled: Boolean(enabled),
      reason: enabled ? String(reason || 'migration_window') : null,
      updatedAt: new Date().toISOString(),
    };
    await this.put(MAINTENANCE_META_KEY, JSON.stringify(state));
    return state;
  }
  async delete(key) {
    this.sql.exec('DELETE FROM oauth WHERE key = ?', key);
  }
  async list({ prefix = '', cursor = '', limit = 1000 } = {}) {
    const size = Math.max(1, Math.min(limit, 1000));
    const rows = this.sql.exec(`SELECT key, expires FROM oauth
      WHERE key > ? AND substr(key, 1, ?) = ? AND (expires IS NULL OR expires > ?)
      ORDER BY key LIMIT ?`, cursor, prefix.length, prefix, Date.now() / 1000, size + 1).toArray();
    const complete = rows.length <= size;
    const page = rows.slice(0, size);
    return { keys: page.map(row => ({ name: row.key, ...(row.expires === null ? {} : { expiration: row.expires }) })),
      list_complete: complete, cursor: complete ? '' : page.at(-1).key };
  }
  clearReceipts(prefix) {
    this.sql.exec("DELETE FROM oauth WHERE substr(key, 1, ?) = ?", prefix.length, prefix);
  }
  async cleanup() {
    this.sql.exec('DELETE FROM oauth WHERE expires <= ?', Date.now() / 1000);
    const next = this.sql.exec('SELECT MIN(expires) AS expires FROM oauth').toArray()[0]?.expires;
    if (next !== null && next !== undefined) await this.storage.setAlarm(Math.max(Date.now() + 60_000, next * 1000));
  }
}
