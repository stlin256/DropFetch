import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';

const TOUCH_INTERVAL = 60_000;

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const digest = (value) => createHash('sha256').update(value).digest('hex');

function sameDigest(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const uploadColumns = `id, subject, name, mime_type AS mime, size, received_size AS received,
  status, sha256, rel_path AS relPath, folder_id AS folderId, trashed_at AS trashedAt,
  trash_root_id AS trashRootId, source_mtime AS sourceMtime,
  prefix_sha256 AS prefixSha256, prefix_bytes AS prefixBytes,
  created_at AS createdAt, updated_at AS updatedAt,
  completed_at AS completedAt`;

export class Store {
  constructor(config) {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(`${config.dataDir}/inbox.sqlite`);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = FULL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS flows (
        state_hash TEXT PRIMARY KEY,
        binding_hash TEXT NOT NULL,
        verifier TEXT NOT NULL,
        nonce TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        subject TEXT NOT NULL,
        display_name TEXT NOT NULL,
        user_agent TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_token ON sessions(token_hash);
      CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at, last_seen);
      CREATE TABLE IF NOT EXISTS uploads (
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        received_size INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('uploading', 'complete')),
        sha256 TEXT,
        rel_path TEXT,
        source_mtime INTEGER,
        prefix_sha256 TEXT,
        prefix_bytes INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS uploads_subject_status ON uploads(subject, status, completed_at DESC);
      CREATE INDEX IF NOT EXISTS uploads_partial_age ON uploads(status, updated_at);
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        parent_id TEXT,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        trashed_at INTEGER,
        trash_root_id TEXT
      );
      CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        target_type TEXT NOT NULL CHECK (target_type IN ('file', 'folder')),
        target_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        rate_limit_bytes INTEGER NOT NULL DEFAULT 0,
        download_limit INTEGER NOT NULL DEFAULT 0,
        download_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS share_grants (
        token_hash TEXT PRIMARY KEY,
        share_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const columns = new Set(this.db.prepare('PRAGMA table_info(uploads)').all().map(row => row.name));
    if (!columns.has('folder_id')) this.db.exec('ALTER TABLE uploads ADD COLUMN folder_id TEXT');
    if (!columns.has('trashed_at')) this.db.exec('ALTER TABLE uploads ADD COLUMN trashed_at INTEGER');
    if (!columns.has('trash_root_id')) this.db.exec('ALTER TABLE uploads ADD COLUMN trash_root_id TEXT');
    if (!columns.has('source_mtime')) this.db.exec('ALTER TABLE uploads ADD COLUMN source_mtime INTEGER');
    if (!columns.has('prefix_sha256')) this.db.exec('ALTER TABLE uploads ADD COLUMN prefix_sha256 TEXT');
    if (!columns.has('prefix_bytes')) this.db.exec('ALTER TABLE uploads ADD COLUMN prefix_bytes INTEGER');
    const shareColumns = new Set(this.db.prepare('PRAGMA table_info(shares)').all().map(row => row.name));
    if (!shareColumns.has('download_limit')) {
      this.db.exec('ALTER TABLE shares ADD COLUMN download_limit INTEGER NOT NULL DEFAULT 0');
    }
    if (!shareColumns.has('download_count')) {
      this.db.exec('ALTER TABLE shares ADD COLUMN download_count INTEGER NOT NULL DEFAULT 0');
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS uploads_folder ON uploads(subject, folder_id, trashed_at);
      CREATE INDEX IF NOT EXISTS folders_parent ON folders(subject, parent_id);
      CREATE INDEX IF NOT EXISTS folders_trash ON folders(subject, trash_root_id);
      CREATE INDEX IF NOT EXISTS shares_subject ON shares(subject, created_at DESC);
      CREATE INDEX IF NOT EXISTS shares_target ON shares(subject, target_type, target_id);
      CREATE INDEX IF NOT EXISTS share_grants_share ON share_grants(share_id);
      CREATE INDEX IF NOT EXISTS share_grants_expiry ON share_grants(expires_at);
    `);
  }

  close() {
    this.db.close();
  }

  prune(now, idleAge) {
    this.db.prepare('DELETE FROM flows WHERE expires_at <= ?').run(now);
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ? OR last_seen <= ?')
      .run(now, now - idleAge);
    this.db.prepare('DELETE FROM share_grants WHERE expires_at <= ?').run(now);
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  createFlow({ state, binding, verifier, nonce, expiresAt, now = Date.now() }) {
    this.db.prepare('DELETE FROM flows WHERE expires_at <= ?').run(now);
    this.db.prepare(`INSERT INTO flows (state_hash, binding_hash, verifier, nonce, expires_at)
      VALUES (?, ?, ?, ?, ?)`).run(digest(state), digest(binding), verifier, nonce, expiresAt);
  }

  takeFlow(state, binding, now) {
    if (typeof state !== 'string' || typeof binding !== 'string' || !state || !binding) return null;
    const stateHash = digest(state);
    const row = this.db.prepare('SELECT binding_hash, verifier, nonce, expires_at FROM flows WHERE state_hash = ?')
      .get(stateHash);
    if (!row) return null;
    if (row.expires_at <= now) {
      this.db.prepare('DELETE FROM flows WHERE state_hash = ?').run(stateHash);
      return null;
    }
    if (!sameDigest(row.binding_hash, digest(binding))) return null;
    const removed = this.db.prepare('DELETE FROM flows WHERE state_hash = ?').run(stateHash);
    if (removed.changes !== 1) return null;
    return { verifier: row.verifier, nonce: row.nonce };
  }

  createSession({ subject, displayName, userAgent, now, maxAge }) {
    const token = randomToken(32);
    this.db.prepare(`INSERT INTO sessions
      (id, token_hash, subject, display_name, user_agent, created_at, last_seen, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      randomToken(16), digest(token), subject, displayName, userAgent.slice(0, 300), now, now, now + maxAge,
    );
    return token;
  }

  sessionByToken(token, idleAge, now) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null;
    const tokenHash = digest(token);
    const row = this.db.prepare(`SELECT id, token_hash, subject, display_name, user_agent,
      created_at, last_seen, expires_at FROM sessions WHERE token_hash = ?`).get(tokenHash);
    if (!row) return null;
    if (row.expires_at <= now || row.last_seen <= now - idleAge) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
      return null;
    }
    if (now - row.last_seen >= TOUCH_INTERVAL) {
      this.db.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').run(now, row.id);
      row.last_seen = now;
    }
    return {
      id: row.id, subject: row.subject, displayName: row.display_name, userAgent: row.user_agent,
      createdAt: row.created_at, lastSeen: row.last_seen, expiresAt: row.expires_at,
    };
  }

  revokeSession(id) {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  revokeSessionByToken(token) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
  }

  revokeAllSessions() {
    return this.db.prepare('DELETE FROM sessions').run().changes;
  }

  listSessions(now = Date.now()) {
    return this.db.prepare(`SELECT id, subject, display_name AS displayName, user_agent AS userAgent,
      created_at AS createdAt, last_seen AS lastSeen, expires_at AS expiresAt
      FROM sessions WHERE expires_at > ? ORDER BY last_seen DESC`).all(now);
  }

  reserveUpload({
    id, subject, name, mimeType, size, folderId = null, sourceMtime = null, prefixSha256 = null,
    prefixBytes = null,
    now, maxFileCount, maxFileBytes, maxTotalBytes,
  }) {
    if (!Number.isInteger(size) || size < 0 || size > maxFileBytes) return { ok: false, reason: 'file_too_large' };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (folderId !== null) {
        const folder = this.db.prepare(`SELECT id FROM folders
          WHERE id = ? AND subject = ? AND trashed_at IS NULL`).get(folderId, subject);
        if (!folder) {
          this.db.exec('ROLLBACK');
          return { ok: false, reason: 'folder_not_found' };
        }
      }
      const stats = this.db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS used
        FROM uploads WHERE subject = ?`).get(subject);
      let reason = null;
      if (stats.count >= maxFileCount) reason = 'too_many_files';
      else if (stats.used + size > maxTotalBytes) reason = 'quota_exceeded';
      if (reason) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason };
      }
      this.db.prepare(`INSERT INTO uploads
        (id, subject, name, mime_type, size, received_size, status, folder_id,
          source_mtime, prefix_sha256, prefix_bytes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 0, 'uploading', ?, ?, ?, ?, ?, ?)`)
        .run(id, subject, name, mimeType, size, folderId, sourceMtime, prefixSha256, prefixBytes,
          now, now);
      this.db.exec('COMMIT');
      return { ok: true };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* no active transaction */ }
      throw error;
    }
  }

  getUpload(id) {
    return this.db.prepare(`SELECT ${uploadColumns} FROM uploads WHERE id = ?`).get(id) || null;
  }

  markReceived(id, received, now) {
    this.db.prepare(`UPDATE uploads SET received_size = ?, updated_at = ?
      WHERE id = ? AND status = 'uploading'`).run(received, now, id);
  }

  completeUpload(id, sha256, relPath, now) {
    const result = this.db.prepare(`UPDATE uploads SET status = 'complete', sha256 = ?,
      rel_path = ?, received_size = size, updated_at = ?, completed_at = ?
      WHERE id = ? AND status = 'uploading'`).run(sha256, relPath, now, now, id);
    return result.changes === 1;
  }

  deleteUpload(id) {
    return this.db.prepare('DELETE FROM uploads WHERE id = ?').run(id).changes === 1;
  }

  nextIndexRevision() {
    const row = this.db.prepare(`INSERT INTO meta (key, value) VALUES ('index_revision', '1')
      ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1
      RETURNING value`).get();
    return Number(row.value);
  }

  getShareResumeKey() {
    this.db.prepare(`INSERT INTO meta (key, value) VALUES ('share_resume_key', ?)
      ON CONFLICT(key) DO NOTHING`).run(randomToken(32));
    return this.db.prepare(`SELECT value FROM meta WHERE key = 'share_resume_key'`).get().value;
  }

  usage(subject) {
    return this.db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS used,
      COALESCE(SUM(CASE WHEN status = 'complete' AND trashed_at IS NULL THEN 1 ELSE 0 END), 0) AS liveFileCount,
      COALESCE(SUM(CASE WHEN status = 'complete' AND trashed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS trashFileCount,
      COALESCE(SUM(CASE WHEN trashed_at IS NOT NULL THEN size ELSE 0 END), 0) AS trashBytes
      FROM uploads WHERE subject = ?`).get(subject);
  }

  listFiles(subject, limit) {
    const files = this.db.prepare(`SELECT id, name, mime_type AS mime, size, sha256,
      rel_path AS relPath, folder_id AS folderId, completed_at AS completedAt FROM uploads
      WHERE subject = ? AND status = 'complete' AND trashed_at IS NULL
      ORDER BY completed_at DESC, id DESC LIMIT ?`).all(subject, limit);
    const total = this.db.prepare(`SELECT COUNT(*) AS count FROM uploads
      WHERE subject = ? AND status = 'complete' AND trashed_at IS NULL`).get(subject).count;
    return { files, total };
  }

  listFilesInFolder(subject, folderId, limit) {
    const files = this.db.prepare(`SELECT id, name, mime_type AS mime, size, sha256,
      rel_path AS relPath, folder_id AS folderId, completed_at AS completedAt FROM uploads
      WHERE subject = ? AND status = 'complete' AND trashed_at IS NULL AND folder_id IS ?
      ORDER BY name COLLATE NOCASE ASC, completed_at DESC, id DESC LIMIT ?`).all(subject, folderId, limit);
    const total = this.db.prepare(`SELECT COUNT(*) AS count FROM uploads
      WHERE subject = ? AND status = 'complete' AND trashed_at IS NULL AND folder_id IS ?`).get(subject, folderId).count;
    return { files, total };
  }

  listPending(subject) {
    return this.db.prepare(`SELECT id, name, mime_type AS mime, size, received_size AS received,
      folder_id AS folderId, source_mtime AS sourceMtime, prefix_sha256 AS prefixSha256,
      prefix_bytes AS prefixBytes,
      created_at AS createdAt, updated_at AS updatedAt FROM uploads
      WHERE subject = ? AND status = 'uploading' ORDER BY created_at DESC`).all(subject);
  }

  listAllUploads() {
    return this.db.prepare(`SELECT ${uploadColumns} FROM uploads`).all();
  }

  partialsOlderThan(cutoff) {
    return this.db.prepare(`SELECT id, subject, name, size, received_size AS received,
      created_at AS createdAt, updated_at AS updatedAt FROM uploads
      WHERE status = 'uploading' AND updated_at < ?`).all(cutoff);
  }

  listAllComplete() {
    return this.db.prepare(`SELECT id, subject, name, mime_type AS mime, size, sha256,
      rel_path AS relPath, folder_id AS folderId, completed_at AS completedAt FROM uploads
      WHERE status = 'complete' AND trashed_at IS NULL ORDER BY completed_at DESC, id DESC`).all();
  }

  listAllLiveCompleteFiles() {
    return this.listAllComplete();
  }

  listCompleteFiles(subject) {
    return this.db.prepare(`SELECT ${uploadColumns} FROM uploads
      WHERE subject = ? AND status = 'complete' ORDER BY completed_at DESC, id DESC`).all(subject);
  }

  listFolders(subject, { includeTrashed = false } = {}) {
    return this.db.prepare(`SELECT id, subject, parent_id AS parentId, name, created_at AS createdAt,
      trashed_at AS trashedAt, trash_root_id AS trashRootId FROM folders
      WHERE subject = ? ${includeTrashed ? '' : 'AND trashed_at IS NULL'}
      ORDER BY name COLLATE NOCASE, id`).all(subject);
  }

  listAllFolders() {
    return this.db.prepare(`SELECT id, subject, parent_id AS parentId, name, created_at AS createdAt,
      trashed_at AS trashedAt, trash_root_id AS trashRootId FROM folders
      WHERE trashed_at IS NULL ORDER BY subject, name COLLATE NOCASE, id`).all();
  }

  getFolder(subject, id) {
    return this.db.prepare(`SELECT id, subject, parent_id AS parentId, name, created_at AS createdAt,
      trashed_at AS trashedAt, trash_root_id AS trashRootId FROM folders
      WHERE subject = ? AND id = ?`).get(subject, id) || null;
  }

  folderNameTaken(subject, parentId, name, excludeId = null) {
    return Boolean(this.db.prepare(`SELECT id FROM folders
      WHERE subject = ? AND parent_id IS ? AND name = ? COLLATE NOCASE
        AND trashed_at IS NULL AND id != ?`).get(subject, parentId, name, excludeId || ''));
  }

  insertFolder({ id, subject, parentId, name, now }) {
    this.db.prepare(`INSERT INTO folders (id, subject, parent_id, name, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(id, subject, parentId, name, now);
  }

  updateFolder(subject, id, { name, parentId }) {
    return this.db.prepare(`UPDATE folders SET name = ?, parent_id = ?
      WHERE subject = ? AND id = ? AND trashed_at IS NULL`).run(name, parentId, subject, id).changes === 1;
  }

  markFolderTrashed(subject, id, now, rootId) {
    return this.db.prepare(`UPDATE folders SET trashed_at = ?, trash_root_id = ?
      WHERE subject = ? AND id = ?`).run(now, rootId, subject, id).changes === 1;
  }

  clearFolderTrash(subject, id, name) {
    return this.db.prepare(`UPDATE folders SET trashed_at = NULL, trash_root_id = NULL, name = ?
      WHERE subject = ? AND id = ?`).run(name, subject, id).changes === 1;
  }

  deleteFolder(subject, id) {
    return this.db.prepare('DELETE FROM folders WHERE subject = ? AND id = ?').run(subject, id).changes === 1;
  }

  getLiveFile(subject, id) {
    return this.db.prepare(`SELECT ${uploadColumns} FROM uploads
      WHERE subject = ? AND id = ? AND status = 'complete' AND trashed_at IS NULL`).get(subject, id) || null;
  }

  updateFile(subject, id, { name, folderId, now }) {
    return this.db.prepare(`UPDATE uploads SET name = ?, folder_id = ?, updated_at = ?
      WHERE subject = ? AND id = ? AND status = 'complete' AND trashed_at IS NULL`)
      .run(name, folderId, now, subject, id).changes === 1;
  }

  markFileTrashed(subject, id, now, rootId) {
    return this.db.prepare(`UPDATE uploads SET trashed_at = ?, trash_root_id = ?, updated_at = ?
      WHERE subject = ? AND id = ? AND status = 'complete'`)
      .run(now, rootId, now, subject, id).changes === 1;
  }

  clearFileTrash(subject, id) {
    return this.db.prepare(`UPDATE uploads SET trashed_at = NULL, trash_root_id = NULL, updated_at = ?
      WHERE subject = ? AND id = ? AND status = 'complete'`)
      .run(Date.now(), subject, id).changes === 1;
  }

  deleteFileRow(subject, id) {
    return this.db.prepare(`DELETE FROM uploads WHERE subject = ? AND id = ? AND status = 'complete'`)
      .run(subject, id).changes === 1;
  }

  createShare({
    id, subject, targetType, targetId, tokenHash, passwordHash, rateLimitBytes,
    downloadLimit = 0, now, expiresAt,
  }) {
    this.db.prepare(`INSERT INTO shares
      (id, subject, target_type, target_id, token_hash, password_hash, rate_limit_bytes,
        download_limit, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, subject, targetType, targetId, tokenHash, passwordHash, rateLimitBytes,
        downloadLimit, now, expiresAt);
  }

  consumeShareDownload(id) {
    const result = this.db.prepare(`UPDATE shares
      SET download_count = download_count + 1
      WHERE id = ? AND (download_limit = 0 OR download_count < download_limit)`).run(id);
    return result.changes === 1;
  }

  shareDownloadAvailable(id) {
    const row = this.db.prepare(`SELECT download_limit AS downloadLimit,
      download_count AS downloadCount FROM shares WHERE id = ?`).get(id);
    return Boolean(row && (row.downloadLimit === 0 || row.downloadCount < row.downloadLimit));
  }

  getShare(subject, id) {
    return this.db.prepare(`SELECT id, subject, target_type AS targetType, target_id AS targetId,
      password_hash AS passwordHash, rate_limit_bytes AS rateLimitBytes,
      download_limit AS downloadLimit, download_count AS downloadCount, created_at AS createdAt,
      expires_at AS expiresAt FROM shares WHERE subject = ? AND id = ?`).get(subject, id) || null;
  }

  findShareByTokenHash(tokenHash) {
    return this.db.prepare(`SELECT id, subject, target_type AS targetType, target_id AS targetId,
      password_hash AS passwordHash, rate_limit_bytes AS rateLimitBytes,
      download_limit AS downloadLimit, download_count AS downloadCount, created_at AS createdAt,
      expires_at AS expiresAt FROM shares WHERE token_hash = ?`).get(tokenHash) || null;
  }

  listShares(subject) {
    return this.db.prepare(`SELECT id, subject, target_type AS targetType, target_id AS targetId,
      password_hash AS passwordHash, rate_limit_bytes AS rateLimitBytes,
      download_limit AS downloadLimit, download_count AS downloadCount, created_at AS createdAt,
      expires_at AS expiresAt FROM shares WHERE subject = ? ORDER BY created_at DESC, id DESC`).all(subject);
  }

  deleteShare(subject, id) {
    const removed = this.db.prepare('DELETE FROM shares WHERE subject = ? AND id = ?').run(subject, id).changes;
    this.db.prepare('DELETE FROM share_grants WHERE share_id = ?').run(id);
    return removed === 1;
  }

  createShareGrant({ tokenHash, shareId, now, expiresAt }) {
    this.db.prepare(`INSERT INTO share_grants (token_hash, share_id, created_at, expires_at)
      VALUES (?, ?, ?, ?)`).run(tokenHash, shareId, now, expiresAt);
  }

  getShareGrant(tokenHash) {
    return this.db.prepare(`SELECT token_hash AS tokenHash, share_id AS shareId,
      created_at AS createdAt, expires_at AS expiresAt FROM share_grants WHERE token_hash = ?`)
      .get(tokenHash) || null;
  }

  deleteShareGrant(tokenHash) {
    return this.db.prepare('DELETE FROM share_grants WHERE token_hash = ?').run(tokenHash).changes === 1;
  }

  deleteShareGrants(shareId) {
    return this.db.prepare('DELETE FROM share_grants WHERE share_id = ?').run(shareId).changes;
  }

  countShares(subject) {
    return this.db.prepare('SELECT COUNT(*) AS count FROM shares WHERE subject = ?').get(subject).count;
  }
}
