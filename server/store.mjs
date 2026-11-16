import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'

export function openStore(filename) {
  if (filename !== ':memory:') {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
    closeSync(openSync(filename, 'a', 0o600))
    chmodSync(filename, 0o600)
    for (const suffix of ['-wal', '-shm']) {
      try { chmodSync(filename + suffix, 0o600) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS documents (
      scope TEXT NOT NULL,
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (scope, kind, id)
    );
    CREATE TABLE IF NOT EXISTS images (
      scope TEXT NOT NULL,
      id TEXT NOT NULL,
      owner TEXT NOT NULL,
      purpose TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      PRIMARY KEY (scope, id)
    );
  `)
  const read = db.prepare('SELECT body FROM documents WHERE scope = ? AND kind = ? AND id = ?')
  const write = db.prepare(`
    INSERT INTO documents (scope, kind, id, body) VALUES (?, ?, ?, ?)
    ON CONFLICT (scope, kind, id) DO UPDATE SET body = excluded.body
  `)
  const list = db.prepare('SELECT body FROM documents WHERE scope = ? AND kind = ?')
  const insert = db.prepare('INSERT INTO documents (scope, kind, id, body) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
  const pendingOrders = db.prepare(`
    SELECT body FROM documents WHERE scope = ? AND kind = 'order'
      AND json_extract(body, '$.payment') IS NOT NULL
      AND ((json_extract(body, '$.stage') IN ('reserved', 'awaiting_acceptance', 'cancelled', 'rematch_pending')
      AND (json_extract(body, '$.payment.status') IN ('pending', 'refund_requested', 'refund_pending', 'refund_exception')
        OR (json_extract(body, '$.stage') = 'awaiting_acceptance'
          AND json_extract(body, '$.payment.status') = 'paid')))
        OR json_extract(body, '$.settlement.status') IN ('available', 'processing')
        OR (json_extract(body, '$.settlement.status') = 'paid' AND json_extract(body, '$.settlement.company.status') = 'processing'))
  `)
  const writeImage = db.prepare('INSERT INTO images VALUES (?, ?, ?, ?, ?, ?)')
  const readImage = db.prepare('SELECT owner, purpose, mime, bytes FROM images WHERE scope = ? AND id = ?')
  const readImageMeta = db.prepare('SELECT owner, purpose FROM images WHERE scope = ? AND id = ?')

  return {
    get(scope, kind, id) {
      const row = read.get(scope, kind, id)
      return row ? JSON.parse(row.body) : null
    },
    set(scope, kind, id, value) {
      write.run(scope, kind, id, JSON.stringify(value))
      return value
    },
    insert(scope, kind, id, value) {
      return insert.run(scope, kind, id, JSON.stringify(value)).changes === 1
    },
    list(scope, kind) {
      return list.all(scope, kind).map(row => JSON.parse(row.body))
    },
    pendingOrders(scope) {
      return pendingOrders.all(scope).map(row => JSON.parse(row.body))
    },
    image(scope, id, withBytes = false) {
      return (withBytes ? readImage : readImageMeta).get(scope, id)
    },
    saveImage(scope, id, owner, purpose, mime, bytes) {
      writeImage.run(scope, id, owner, purpose, mime, bytes)
    },
    migratePreview(from, scope, actorId) {
      const orderId = id => createHash('sha256').update(actorId + ':legacy:' + id).digest('hex').slice(0, 32)
      const memberId = id => ['preview-sender', 'preview-runner'].includes(id) ? actorId : id
      for (const row of db.prepare('SELECT kind, id, body FROM documents WHERE scope = ?').all(from)) {
        const value = JSON.parse(row.body)
        let id = row.id
        if (row.kind === 'order') {
          id = orderId(row.id)
          value.id = id
          value.ownerId = memberId(value.ownerId)
          value.runnerId = memberId(value.runnerId)
          if (value.pastPayments) value.pastPayments = value.pastPayments.map(entry => ({ ...entry, runnerId: memberId(entry.runnerId) }))
          write.run(scope, 'legacyOrder', actorId + ':' + row.id, JSON.stringify({ id }))
        }
        if (row.kind === 'paymentRoute') value.orderId = orderId(value.orderId)
        write.run(scope, row.kind, id, JSON.stringify(value))
      }
      for (const image of db.prepare('SELECT * FROM images WHERE scope = ?').all(from)) {
        writeImage.run(scope, image.id, memberId(image.owner), image.purpose, image.mime, image.bytes)
      }
    },
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = fn()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    close() {
      db.close()
    }
  }
}
