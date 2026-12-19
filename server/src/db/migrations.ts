import { SqliteDb } from './client';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_v2_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id            TEXT PRIMARY KEY,
        username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
        email         TEXT UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
        is_active     INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invites (
        id         TEXT PRIMARY KEY,
        code_hash  TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES users(id),
        email_hint TEXT,
        expires_at TEXT NOT NULL,
        used_by    TEXT REFERENCES users(id),
        used_at    TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id                 TEXT PRIMARY KEY,
        user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        refresh_token_hash TEXT NOT NULL UNIQUE,
        device_name        TEXT NOT NULL,
        platform           TEXT NOT NULL CHECK (platform IN ('desktop', 'android', 'web')),
        expires_at         TEXT NOT NULL,
        last_used_at       TEXT NOT NULL,
        revoked_at         TEXT,
        created_at         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS library_roots (
        id         TEXT PRIMARY KEY,
        label      TEXT NOT NULL,
        path       TEXT NOT NULL UNIQUE,
        is_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artists (
        id             TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        norm_name      TEXT NOT NULL UNIQUE,
        bio_en         TEXT,
        bio_ru         TEXT,
        banner_url     TEXT,
        thumb_url      TEXT,
        genre          TEXT,
        info_synced_at TEXT,
        updated_at     TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS albums (
        id           TEXT PRIMARY KEY,
        title        TEXT NOT NULL,
        norm_key     TEXT NOT NULL UNIQUE,
        album_artist TEXT NOT NULL,
        year         INTEGER,
        cover_hash   TEXT,
        updated_at   TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tracks (
        id           TEXT PRIMARY KEY,
        root_id      TEXT NOT NULL REFERENCES library_roots(id),
        rel_path     TEXT NOT NULL,
        title        TEXT NOT NULL,
        artist_id    TEXT NOT NULL REFERENCES artists(id),
        artist_name  TEXT NOT NULL,
        album_id     TEXT NOT NULL REFERENCES albums(id),
        album_title  TEXT NOT NULL,
        track_number INTEGER,
        disc_number  INTEGER,
        year         INTEGER,
        genre        TEXT,
        duration_sec REAL NOT NULL DEFAULT 0,
        bitrate_kbps INTEGER,
        sample_rate  INTEGER,
        mime_type    TEXT NOT NULL,
        file_size    INTEGER NOT NULL,
        mtime_ms     INTEGER NOT NULL,
        content_etag TEXT NOT NULL,
        cover_hash   TEXT,
        is_available INTEGER NOT NULL DEFAULT 1,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL,
        UNIQUE(root_id, rel_path)
      );
      CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_id);
      CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_id);
      CREATE INDEX IF NOT EXISTS idx_tracks_updated ON tracks(updated_at);
      CREATE INDEX IF NOT EXISTS idx_tracks_available ON tracks(is_available);

      CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
        title, artist_name, album_title,
        content='tracks', content_rowid='rowid',
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
        INSERT INTO tracks_fts(rowid, title, artist_name, album_title)
        VALUES (new.rowid, new.title, new.artist_name, new.album_title);
      END;

      CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
        INSERT INTO tracks_fts(tracks_fts, rowid, title, artist_name, album_title)
        VALUES ('delete', old.rowid, old.title, old.artist_name, old.album_title);
      END;

      CREATE TRIGGER IF NOT EXISTS tracks_au AFTER UPDATE OF title, artist_name, album_title ON tracks BEGIN
        INSERT INTO tracks_fts(tracks_fts, rowid, title, artist_name, album_title)
        VALUES ('delete', old.rowid, old.title, old.artist_name, old.album_title);
        INSERT INTO tracks_fts(rowid, title, artist_name, album_title)
        VALUES (new.rowid, new.title, new.artist_name, new.album_title);
      END;

      CREATE TABLE IF NOT EXISTS lyrics_cache (
        track_id   TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        content    TEXT,
        is_synced  INTEGER NOT NULL DEFAULT 0,
        source     TEXT NOT NULL CHECK (source IN ('lrc_file', 'embedded', 'lrclib', 'none')),
        fetched_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS translations_cache (
        cache_key   TEXT PRIMARY KEY,
        target_lang TEXT NOT NULL,
        translated  TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS likes (
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id   TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, track_id)
      );
      CREATE INDEX IF NOT EXISTS idx_likes_track ON likes(track_id);

      CREATE TABLE IF NOT EXISTS playlists (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        cover_hash  TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists(user_id);

      CREATE TABLE IF NOT EXISTS playlist_tracks (
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        track_id    TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL,
        added_at    TEXT NOT NULL,
        PRIMARY KEY (playlist_id, track_id)
      );
      CREATE INDEX IF NOT EXISTS idx_playlist_tracks_pos ON playlist_tracks(playlist_id, position);
      CREATE INDEX IF NOT EXISTS idx_playlist_tracks_track ON playlist_tracks(track_id);

      CREATE TABLE IF NOT EXISTS play_events (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id     TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        listened_sec REAL NOT NULL CHECK (listened_sec >= 0),
        played_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_play_events_user_time ON play_events(user_id, played_at DESC);

      CREATE TABLE IF NOT EXISTS scan_jobs (
        id          TEXT PRIMARY KEY,
        root_id     TEXT REFERENCES library_roots(id),
        status      TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
        total_files INTEGER NOT NULL DEFAULT 0,
        processed   INTEGER NOT NULL DEFAULT 0,
        added       INTEGER NOT NULL DEFAULT 0,
        updated     INTEGER NOT NULL DEFAULT 0,
        missing     INTEGER NOT NULL DEFAULT 0,
        error       TEXT,
        started_at  TEXT,
        finished_at TEXT,
        created_at  TEXT NOT NULL
      );
    `,
  },
];

export function runMigrations(db: SqliteDb): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>)
      .map((r) => r.version)
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, new Date().toISOString());
    });
    apply();
  }
}
