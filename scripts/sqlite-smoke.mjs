/* eslint-disable @typescript-eslint/explicit-function-return-type */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app } from 'electron'

const userDataOverride = process.env['COMPANION_USER_DATA']?.trim()
if (userDataOverride) {
  app.setPath('userData', path.resolve(userDataOverride))
}

async function main() {
  await app.whenReady()
  const baseDir = userDataOverride ? app.getPath('userData') : os.tmpdir()
  fs.mkdirSync(baseDir, { recursive: true })
  const smokeDir = fs.mkdtempSync(path.join(baseDir, 'sqlite-smoke-'))
  const dbPath = path.join(smokeDir, 'smoke.db')
  const backupPath = path.join(smokeDir, 'smoke-backup.db')

  const db = new DatabaseSync(dbPath)
  try {
    const wal = db.prepare('PRAGMA journal_mode = WAL;').get()
    if (!wal || wal.journal_mode !== 'wal') {
      throw new Error(`Expected WAL mode, got ${JSON.stringify(wal)}`)
    }

    db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);')
    db.prepare('INSERT INTO items (name) VALUES (?);').run('electron-sqlite-ok')

    const row = db.prepare('SELECT name FROM items WHERE id = 1;').get()
    if (!row || row.name !== 'electron-sqlite-ok') {
      throw new Error(`Unexpected row: ${JSON.stringify(row)}`)
    }

    if (typeof db.backup === 'function') {
      await db.backup(backupPath)
    } else {
      const { backup } = await import('node:sqlite')
      await backup(db, backupPath)
    }

    if (!fs.existsSync(backupPath)) {
      throw new Error('Backup file was not created')
    }

    console.log(
      JSON.stringify({
        ok: true,
        electron: process.versions.electron,
        node: process.versions.node,
        journalMode: wal.journal_mode,
        row: row.name
      })
    )
  } finally {
    db.close()
    fs.rmSync(smokeDir, { recursive: true, force: true })
    app.quit()
  }
}

main().catch((err) => {
  console.error('SQLite smoke test failed:', err)
  app.exit(1)
})
