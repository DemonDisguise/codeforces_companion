import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'

describe('environment smoke test', () => {
  it('opens a temp SQLite database with WAL mode', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-companion-test-'))
    const dbPath = path.join(tmpDir, 'smoke.db')
    const db = new DatabaseSync(dbPath)
    try {
      const wal = db.prepare('PRAGMA journal_mode = WAL;').get() as { journal_mode: string }
      expect(wal.journal_mode).toBe('wal')
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);')
      db.prepare('INSERT INTO items (name) VALUES (?);').run('ok')
      const row = db.prepare('SELECT name FROM items WHERE id = 1;').get() as { name: string }
      expect(row.name).toBe('ok')
    } finally {
      db.close()
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })
})
