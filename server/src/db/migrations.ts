import { SqliteDb } from './client';
import { backfillTrackArtists, collapseParentheticalArtistAliases, splitKnownCollaborations, mergeDuplicateAlbums } from '../utils/artists';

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
  {
    version: 2,
    name: 'add_track_artists',
    sql: `
      CREATE TABLE IF NOT EXISTS track_artists (
        track_id  TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        position  INTEGER NOT NULL,
        PRIMARY KEY (track_id, artist_id)
      );
      CREATE INDEX IF NOT EXISTS idx_track_artists_artist ON track_artists(artist_id);
      CREATE INDEX IF NOT EXISTS idx_track_artists_track ON track_artists(track_id);
    `,
  },
  {
    version: 3,
    name: 'split_comma_artists_and_merge_albums',
    sql: `SELECT 1;`,
  },
  {
    version: 4,
    name: 'collapse_artist_parens_and_merge_albums_v2',
    sql: `SELECT 1;`,
  },
  {
    version: 5,
    name: 'split_known_ampersand_collabs_and_merge',
    sql: `SELECT 1;`,
  },
  {
    version: 6,
    name: 'phase2_core_tables_and_columns',
    sql: `
      CREATE TABLE IF NOT EXISTS server_settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS import_jobs (
        id             TEXT PRIMARY KEY,
        user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider       TEXT NOT NULL,
        external_id    TEXT NOT NULL,
        title          TEXT NOT NULL,
        artist         TEXT NOT NULL,
        album          TEXT,
        cover_url      TEXT,
        status         TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
        progress       REAL NOT NULL DEFAULT 0,
        mode           TEXT NOT NULL DEFAULT 'none' CHECK (mode IN ('full', 'preview', 'none')),
        error          TEXT,
        local_track_id TEXT REFERENCES tracks(id) ON DELETE SET NULL,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        finished_at    TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_import_jobs_user_created ON import_jobs(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_import_jobs_status ON import_jobs(status);

      CREATE TABLE IF NOT EXISTS audit_logs (
        id            TEXT PRIMARY KEY,
        actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        actor_username TEXT NOT NULL,
        action        TEXT NOT NULL,
        target_type   TEXT,
        target_id     TEXT,
        details_json  TEXT,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);

      CREATE TABLE IF NOT EXISTS external_cache (
        cache_key    TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        expires_at   TEXT NOT NULL,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_external_cache_expires ON external_cache(expires_at);

      CREATE TABLE IF NOT EXISTS sync_tombstones (
        entity_type TEXT NOT NULL CHECK (entity_type IN ('track', 'playlist', 'album', 'artist')),
        entity_id   TEXT NOT NULL,
        user_id     TEXT,
        deleted_at  TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );
      CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted ON sync_tombstones(deleted_at);

      CREATE TRIGGER IF NOT EXISTS tracks_tombstone_ad AFTER DELETE ON tracks BEGIN
        INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_id, user_id, deleted_at)
        VALUES ('track', old.id, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END;

      CREATE TRIGGER IF NOT EXISTS playlists_tombstone_ad AFTER DELETE ON playlists BEGIN
        INSERT OR REPLACE INTO sync_tombstones (entity_type, entity_id, user_id, deleted_at)
        VALUES ('playlist', old.id, old.user_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END;

      CREATE INDEX IF NOT EXISTS idx_play_events_user_played ON play_events(user_id, played_at);
      CREATE INDEX IF NOT EXISTS idx_play_events_track ON play_events(track_id);
      CREATE INDEX IF NOT EXISTS idx_tracks_artist_avail ON tracks(artist_id, is_available);
      CREATE INDEX IF NOT EXISTS idx_tracks_genre ON tracks(genre);
    `,
  },
  {
    version: 7,
    name: 'fts5_vacuum_safe_and_scan_cancelled',
    sql: `
      DROP TRIGGER IF EXISTS tracks_ai;
      DROP TRIGGER IF EXISTS tracks_ad;
      DROP TRIGGER IF EXISTS tracks_au;
      DROP TABLE IF EXISTS tracks_fts;

      CREATE VIRTUAL TABLE tracks_fts USING fts5(
        track_id UNINDEXED,
        title,
        artist_name,
        album_title,
        tokenize='unicode61 remove_diacritics 2'
      );

      INSERT INTO tracks_fts(track_id, title, artist_name, album_title)
      SELECT id, title, artist_name, album_title FROM tracks;

      CREATE TRIGGER tracks_ai AFTER INSERT ON tracks BEGIN
        INSERT INTO tracks_fts(track_id, title, artist_name, album_title)
        VALUES (new.id, new.title, new.artist_name, new.album_title);
      END;

      CREATE TRIGGER tracks_ad AFTER DELETE ON tracks BEGIN
        DELETE FROM tracks_fts WHERE track_id = old.id;
      END;

      CREATE TRIGGER tracks_au AFTER UPDATE OF title, artist_name, album_title ON tracks BEGIN
        DELETE FROM tracks_fts WHERE track_id = old.id;
        INSERT INTO tracks_fts(track_id, title, artist_name, album_title)
        VALUES (new.id, new.title, new.artist_name, new.album_title);
      END;

      CREATE TABLE scan_jobs_new (
        id          TEXT PRIMARY KEY,
        root_id     TEXT REFERENCES library_roots(id) ON DELETE SET NULL,
        status      TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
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

      INSERT INTO scan_jobs_new (
        id, root_id, status, total_files, processed, added, updated, missing, error, started_at, finished_at, created_at
      )
      SELECT
        id, root_id, status, total_files, processed, added, updated, missing, error, started_at, finished_at, created_at
      FROM scan_jobs;

      DROP TABLE scan_jobs;
      ALTER TABLE scan_jobs_new RENAME TO scan_jobs;
    `,
  },
  {
    version: 8,
    name: 'external_track_links',
    sql: `
      CREATE TABLE IF NOT EXISTS external_track_links (
        provider     TEXT NOT NULL,
        external_id  TEXT NOT NULL,
        track_id     TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        quality_tier TEXT NOT NULL DEFAULT 'unknown',
        is_lossless  INTEGER NOT NULL DEFAULT 0,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (provider, external_id)
      );
      CREATE INDEX IF NOT EXISTS idx_external_track_links_track ON external_track_links(track_id);
    `,
  },
  {
    version: 9,
    name: 'recommendation_engine_v2',
    sql: `
      CREATE INDEX IF NOT EXISTS idx_play_events_played_at ON play_events(played_at DESC);
      CREATE INDEX IF NOT EXISTS idx_play_events_user_track ON play_events(user_id, track_id);
      CREATE INDEX IF NOT EXISTS idx_play_events_session ON play_events(session_id) WHERE session_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_tracks_mb_recording ON tracks(mb_recording_id) WHERE mb_recording_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_artists_mb_artist ON artists(mb_artist_id) WHERE mb_artist_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS external_play_events (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider       TEXT NOT NULL,
        external_id    TEXT NOT NULL,
        artist_name    TEXT,
        track_title    TEXT,
        genre          TEXT,
        listened_sec   REAL NOT NULL CHECK (listened_sec >= 0),
        completed      INTEGER NOT NULL DEFAULT 0,
        skipped        INTEGER NOT NULL DEFAULT 0,
        source_context TEXT,
        played_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_external_play_events_user_time ON external_play_events(user_id, played_at DESC);
      CREATE INDEX IF NOT EXISTS idx_external_play_events_ext ON external_play_events(provider, external_id);

      CREATE TABLE IF NOT EXISTS track_audio_features (
        track_id       TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        lufs           REAL,
        lra            REAL,
        true_peak_db   REAL,
        bpm            REAL,
        musical_key    TEXT,
        energy         REAL,
        chill          REAL,
        tempo_bucket   TEXT,
        mood_tags_json TEXT,
        source         TEXT NOT NULL DEFAULT 'ffmpeg_ebur128',
        analyzed_at    TEXT NOT NULL,
        file_mtime_ms  INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_track_audio_features_energy ON track_audio_features(energy);
      CREATE INDEX IF NOT EXISTS idx_track_audio_features_tempo_bucket ON track_audio_features(tempo_bucket);
      CREATE INDEX IF NOT EXISTS idx_track_audio_features_analyzed_at ON track_audio_features(analyzed_at);

      CREATE TABLE IF NOT EXISTS track_tags (
        track_id   TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        tag        TEXT NOT NULL,
        weight     REAL NOT NULL DEFAULT 1.0,
        source     TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (track_id, tag, source)
      );
      CREATE INDEX IF NOT EXISTS idx_track_tags_tag_weight ON track_tags(tag, weight DESC);
      CREATE INDEX IF NOT EXISTS idx_track_tags_track ON track_tags(track_id);

      CREATE TABLE IF NOT EXISTS artist_tags (
        artist_id  TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        tag        TEXT NOT NULL,
        weight     REAL NOT NULL DEFAULT 1.0,
        source     TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (artist_id, tag, source)
      );
      CREATE INDEX IF NOT EXISTS idx_artist_tags_tag_weight ON artist_tags(tag, weight DESC);
      CREATE INDEX IF NOT EXISTS idx_artist_tags_artist ON artist_tags(artist_id);

      CREATE TABLE IF NOT EXISTS artist_relations (
        artist_id               TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        related_name            TEXT NOT NULL,
        related_norm_name       TEXT NOT NULL,
        related_local_artist_id TEXT REFERENCES artists(id) ON DELETE SET NULL,
        source                  TEXT NOT NULL,
        weight                  REAL NOT NULL DEFAULT 1.0,
        rank                    INTEGER,
        synced_at               TEXT NOT NULL,
        PRIMARY KEY (artist_id, related_norm_name, source)
      );
      CREATE INDEX IF NOT EXISTS idx_artist_relations_artist_weight ON artist_relations(artist_id, weight DESC);
      CREATE INDEX IF NOT EXISTS idx_artist_relations_local ON artist_relations(related_local_artist_id);
      CREATE INDEX IF NOT EXISTS idx_artist_relations_norm ON artist_relations(related_norm_name);

      CREATE TABLE IF NOT EXISTS item_similarity (
        track_id          TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        neighbor_track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        score             REAL NOT NULL,
        coplay_score      REAL NOT NULL DEFAULT 0,
        like_score        REAL NOT NULL DEFAULT 0,
        playlist_score    REAL NOT NULL DEFAULT 0,
        support           INTEGER NOT NULL DEFAULT 0,
        updated_at        TEXT NOT NULL,
        PRIMARY KEY (track_id, neighbor_track_id)
      );
      CREATE INDEX IF NOT EXISTS idx_item_similarity_track_score ON item_similarity(track_id, score DESC);
      CREATE INDEX IF NOT EXISTS idx_item_similarity_neighbor ON item_similarity(neighbor_track_id);

      CREATE TABLE IF NOT EXISTS artist_similarity (
        artist_id          TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        neighbor_artist_id TEXT NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
        score              REAL NOT NULL,
        collab_score       REAL NOT NULL DEFAULT 0,
        cf_score           REAL NOT NULL DEFAULT 0,
        tag_score          REAL NOT NULL DEFAULT 0,
        external_score     REAL NOT NULL DEFAULT 0,
        updated_at         TEXT NOT NULL,
        PRIMARY KEY (artist_id, neighbor_artist_id)
      );
      CREATE INDEX IF NOT EXISTS idx_artist_similarity_artist_score ON artist_similarity(artist_id, score DESC);

      CREATE TABLE IF NOT EXISTS track_stats_global (
        track_id           TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
        play_count         INTEGER NOT NULL DEFAULT 0,
        unique_listeners   INTEGER NOT NULL DEFAULT 0,
        complete_count     INTEGER NOT NULL DEFAULT 0,
        skip_count         INTEGER NOT NULL DEFAULT 0,
        like_count         INTEGER NOT NULL DEFAULT 0,
        playlist_count     INTEGER NOT NULL DEFAULT 0,
        completion_rate    REAL NOT NULL DEFAULT 0,
        popularity_score   REAL NOT NULL DEFAULT 0,
        recent_trend_score REAL NOT NULL DEFAULT 0,
        updated_at         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_track_stats_global_popularity ON track_stats_global(popularity_score DESC);
      CREATE INDEX IF NOT EXISTS idx_track_stats_global_trend ON track_stats_global(recent_trend_score DESC);

      CREATE TABLE IF NOT EXISTS user_track_stats (
        user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        track_id         TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
        play_count       INTEGER NOT NULL DEFAULT 0,
        complete_count   INTEGER NOT NULL DEFAULT 0,
        skip_count       INTEGER NOT NULL DEFAULT 0,
        fast_skip_count  INTEGER NOT NULL DEFAULT 0,
        decayed_affinity REAL NOT NULL DEFAULT 0,
        last_played_at   TEXT,
        first_played_at  TEXT,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (user_id, track_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_track_stats_user_affinity ON user_track_stats(user_id, decayed_affinity DESC);
      CREATE INDEX IF NOT EXISTS idx_user_track_stats_user_last_played ON user_track_stats(user_id, last_played_at DESC);

      CREATE TABLE IF NOT EXISTS user_taste_profiles (
        user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        profile_json TEXT NOT NULL,
        total_plays  INTEGER NOT NULL DEFAULT 0,
        total_likes  INTEGER NOT NULL DEFAULT 0,
        version      INTEGER NOT NULL DEFAULT 1,
        dirty        INTEGER NOT NULL DEFAULT 1,
        updated_at   TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_feedback (
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK (target_type IN ('track', 'artist', 'genre')),
        target_id   TEXT NOT NULL,
        feedback    TEXT NOT NULL CHECK (feedback IN ('dislike', 'hide', 'less_like_this')),
        reason      TEXT,
        created_at  TEXT NOT NULL,
        expires_at  TEXT,
        PRIMARY KEY (user_id, target_type, target_id)
      );
      CREATE INDEX IF NOT EXISTS idx_user_feedback_user_type ON user_feedback(user_id, target_type);
      CREATE INDEX IF NOT EXISTS idx_user_feedback_user_feedback ON user_feedback(user_id, feedback);

      CREATE TABLE IF NOT EXISTS user_rec_preferences (
        user_id              TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        exploration_weight   REAL NOT NULL DEFAULT 0.35,
        diversity_strength   REAL NOT NULL DEFAULT 0.45,
        external_ratio       REAL NOT NULL DEFAULT 0.2,
        timezone_offset_min  INTEGER NOT NULL DEFAULT 0,
        preferred_moods_json TEXT NOT NULL DEFAULT '[]',
        updated_at           TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rec_home_cache (
        user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        cache_key    TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        generated_at TEXT NOT NULL,
        expires_at   TEXT NOT NULL,
        PRIMARY KEY (user_id, cache_key)
      );
      CREATE INDEX IF NOT EXISTS idx_rec_home_cache_expires ON rec_home_cache(expires_at);

      CREATE TABLE IF NOT EXISTS rec_jobs (
        id              TEXT PRIMARY KEY,
        kind            TEXT NOT NULL CHECK (kind IN ('rebuild_index', 'enrich_metadata', 'audio_analysis')),
        status          TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
        total_items     INTEGER NOT NULL DEFAULT 0,
        processed_items INTEGER NOT NULL DEFAULT 0,
        succeeded_items INTEGER NOT NULL DEFAULT 0,
        failed_items    INTEGER NOT NULL DEFAULT 0,
        message         TEXT,
        error_text      TEXT,
        started_at      TEXT,
        finished_at     TEXT,
        created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_rec_jobs_kind_status ON rec_jobs(kind, status);
      CREATE INDEX IF NOT EXISTS idx_rec_jobs_created ON rec_jobs(created_at DESC);
    `,
  },
];

function ensureV9Columns(db: SqliteDb): void {
  addColumnIfMissing(db, 'tracks', 'genres_json', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'bpm', 'REAL');
  addColumnIfMissing(db, 'tracks', 'musical_key', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'mood', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'language', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'record_label', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'original_year', 'INTEGER');
  addColumnIfMissing(db, 'tracks', 'isrc', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'mb_recording_id', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'mb_artist_id', 'TEXT');
  addColumnIfMissing(db, 'tracks', 'replaygain_db', 'REAL');

  addColumnIfMissing(db, 'artists', 'style', 'TEXT');
  addColumnIfMissing(db, 'artists', 'mood', 'TEXT');
  addColumnIfMissing(db, 'artists', 'country', 'TEXT');
  addColumnIfMissing(db, 'artists', 'formed_year', 'INTEGER');
  addColumnIfMissing(db, 'artists', 'mb_artist_id', 'TEXT');

  addColumnIfMissing(db, 'play_events', 'played_ms', 'INTEGER');
  addColumnIfMissing(db, 'play_events', 'session_id', 'TEXT');
  addColumnIfMissing(db, 'play_events', 'local_hour', 'INTEGER');
  addColumnIfMissing(db, 'play_events', 'is_fast_skip', 'INTEGER NOT NULL DEFAULT 0');
}

function addColumnIfMissing(db: SqliteDb, table: string, column: string, ddl: string): void {
  const cols = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

export function rebuildTracksFts(db: SqliteDb): number {
  const tx = db.transaction(() => {
    db.exec('DELETE FROM tracks_fts');
    const info = db
      .prepare(`
        INSERT INTO tracks_fts(track_id, title, artist_name, album_title)
        SELECT id, title, artist_name, album_title FROM tracks
      `)
      .run();
    return info.changes;
  });
  return tx();
}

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

  const newlyApplied = new Set<number>();
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const apply = db.transaction(() => {
      if (migration.version === 6) {
        addColumnIfMissing(db, 'play_events', 'duration_played_sec', 'REAL');
        addColumnIfMissing(db, 'play_events', 'completed', 'INTEGER NOT NULL DEFAULT 0');
        addColumnIfMissing(db, 'play_events', 'skipped', 'INTEGER NOT NULL DEFAULT 0');
        addColumnIfMissing(db, 'play_events', 'source_context', 'TEXT');
        addColumnIfMissing(db, 'sessions', 'previous_refresh_token_hash', 'TEXT');
        db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_prev_refresh ON sessions(previous_refresh_token_hash)');
      }
      if (migration.version === 9) {
        ensureV9Columns(db);
      }
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, new Date().toISOString());
    });
    apply();
    newlyApplied.add(migration.version);
  }

  // Ensure defensive column alignment even on DBs partially migrated during development.
  addColumnIfMissing(db, 'play_events', 'duration_played_sec', 'REAL');
  addColumnIfMissing(db, 'play_events', 'completed', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'play_events', 'skipped', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'play_events', 'source_context', 'TEXT');
  addColumnIfMissing(db, 'sessions', 'previous_refresh_token_hash', 'TEXT');
  ensureV9Columns(db);

  const runRefresh = newlyApplied.has(3) || newlyApplied.has(4) || newlyApplied.has(5);
  backfillTrackArtists(db, runRefresh);
  if (runRefresh) {
    collapseParentheticalArtistAliases(db);
    splitKnownCollaborations(db);
    mergeDuplicateAlbums(db);
  }
}
