import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrations';
import { AUDIO_MIME_BY_EXT } from '../src/utils/paths';
import { generateId, normalizeKey, sha256Hex } from '../src/utils/crypto';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

function main() {
  const sourcePath = path.resolve(getArg('--source') ?? './database.sqlite');
  const targetPath = path.resolve(getArg('--target') ?? './data/mwl.sqlite');
  const musicRoot = getArg('--music-root');
  const userMapPath = getArg('--user-map');

  if (!fs.existsSync(sourcePath)) {
    console.error(`Source DB not found: ${sourcePath}`);
    process.exit(1);
  }
  if (!musicRoot) {
    console.error('Usage: node dist-v2/scripts/migrate-v1-to-v2.js --source ./database.sqlite --target ./data/mwl.sqlite --music-root /srv/music [--user-map ./uid-map.json]');
    process.exit(1);
  }

  const normalizedRoot = musicRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const uidMap: Record<string, string> = userMapPath && fs.existsSync(userMapPath)
    ? (JSON.parse(fs.readFileSync(userMapPath, 'utf8')) as Record<string, string>)
    : {};

  const backupPath = `${sourcePath}.bak-${Date.now()}`;
  fs.copyFileSync(sourcePath, backupPath);
  console.log(`Backed up source DB to ${backupPath}`);

  const src = new Database(sourcePath, { readonly: true });
  const dst = openDatabase(targetPath, false);
  runMigrations(dst);

  try {
    const now = new Date().toISOString();
    const rootId = generateId();
    const existingRoot = dst
      .prepare('SELECT id FROM library_roots WHERE path = ?')
      .get(musicRoot) as { id: string } | undefined;
    const activeRootId = existingRoot?.id ?? rootId;
    if (!existingRoot) {
      dst
        .prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)')
        .run(activeRootId, 'Migrated Library', musicRoot, now);
    }

    const oldTracks = src
      .prepare('SELECT id, title, artist, album, duration, path FROM tracks')
      .all() as Array<{
      id: string;
      title: string | null;
      artist: string | null;
      album: string | null;
      duration: number | null;
      path: string;
    }>;

    const getOrCreateArtist = (name: string): string => {
      const clean = name.trim() || 'Unknown Artist';
      const norm = normalizeKey(clean);
      const found = dst.prepare('SELECT id FROM artists WHERE norm_name = ?').get(norm) as { id: string } | undefined;
      if (found) return found.id;
      const id = generateId();
      dst.prepare('INSERT INTO artists (id, name, norm_name, updated_at) VALUES (?, ?, ?, ?)').run(id, clean, norm, now);
      return id;
    };

    const getOrCreateAlbum = (title: string, artist: string): string => {
      const cleanTitle = title.trim() || 'Unknown Album';
      const cleanArtist = artist.trim() || 'Unknown Artist';
      const normKey = `${normalizeKey(cleanTitle)}::${normalizeKey(cleanArtist)}`;
      const found = dst.prepare('SELECT id FROM albums WHERE norm_key = ?').get(normKey) as { id: string } | undefined;
      if (found) return found.id;
      const id = generateId();
      dst
        .prepare('INSERT INTO albums (id, title, norm_key, album_artist, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, cleanTitle, normKey, cleanArtist, now);
      return id;
    };

    const insertTrack = dst.prepare(`
      INSERT INTO tracks (
        id, root_id, rel_path, title, artist_id, artist_name, album_id, album_title,
        duration_sec, mime_type, file_size, mtime_ms, content_etag, is_available, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 1, ?, ?)
      ON CONFLICT(root_id, rel_path) DO UPDATE SET
        title = excluded.title,
        artist_id = excluded.artist_id,
        artist_name = excluded.artist_name,
        album_id = excluded.album_id,
        album_title = excluded.album_title,
        duration_sec = excluded.duration_sec,
        updated_at = excluded.updated_at
    `);

    const migrateTracks = dst.transaction(() => {
      let count = 0;
      for (const t of oldTracks) {
        const normalizedPath = t.path.replace(/\\/g, '/');
        const relPath = normalizedPath.startsWith(normalizedRoot + '/')
          ? normalizedPath.slice(normalizedRoot.length + 1)
          : path.basename(normalizedPath);
        const artistName = t.artist ?? 'Unknown Artist';
        const albumTitle = t.album ?? 'Unknown Album';
        const artistId = getOrCreateArtist(artistName);
        const albumId = getOrCreateAlbum(albumTitle, artistName);
        const ext = path.extname(relPath).toLowerCase();
        const mimeType = AUDIO_MIME_BY_EXT[ext] ?? 'audio/mpeg';
        const title = t.title ?? path.basename(relPath, ext);
        const etag = sha256Hex(`${t.id}:${relPath}`).slice(0, 24);

        insertTrack.run(
          t.id,
          activeRootId,
          relPath,
          title,
          artistId,
          artistName,
          albumId,
          albumTitle,
          Number.isFinite(t.duration) ? t.duration : 0,
          mimeType,
          etag,
          now,
          now
        );
        count++;
      }
      return count;
    });

    const migratedTracks = migrateTracks();
    console.log(`Migrated ${migratedTracks} tracks. Run a v2 scan afterwards to populate file_size, mtime_ms, and derived WebP covers.`);

    let migratedLikes = 0;
    let migratedPlaylists = 0;

    if (Object.keys(uidMap).length > 0) {
      const oldLikes = src.prepare('SELECT uid, trackId FROM likes').all() as Array<{ uid: string; trackId: string }>;
      const insertLike = dst.prepare('INSERT OR IGNORE INTO likes (user_id, track_id, created_at) VALUES (?, ?, ?)');
      for (const l of oldLikes) {
        const mappedUser = uidMap[l.uid];
        if (!mappedUser) continue;
        const info = insertLike.run(mappedUser, l.trackId, now);
        migratedLikes += info.changes;
      }

      const oldPlaylists = src
        .prepare('SELECT id, uid, name, tracks, createdAt FROM playlists')
        .all() as Array<{ id: string; uid: string; name: string; tracks: string; createdAt: string | null }>;
      const insertPlaylist = dst.prepare(`
        INSERT OR IGNORE INTO playlists (id, user_id, name, description, created_at, updated_at)
        VALUES (?, ?, ?, '', ?, ?)
      `);
      const insertPt = dst.prepare(`
        INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
        VALUES (?, ?, ?, ?)
      `);

      for (const p of oldPlaylists) {
        const mappedUser = uidMap[p.uid];
        if (!mappedUser) continue;
        insertPlaylist.run(p.id, mappedUser, p.name || 'Untitled', p.createdAt ?? now, now);
        try {
          const trackIds = JSON.parse(p.tracks) as unknown;
          if (Array.isArray(trackIds)) {
            let pos = 0;
            for (const tid of trackIds) {
              if (typeof tid !== 'string') continue;
              const exists = dst.prepare('SELECT id FROM tracks WHERE id = ?').get(tid);
              if (exists) {
                insertPt.run(p.id, tid, pos++, now);
              }
            }
          }
        } catch {
          console.warn(`Skipped malformed tracks JSON for playlist ${p.id}`);
        }
        migratedPlaylists++;
      }
      console.log(`Migrated ${migratedLikes} likes and ${migratedPlaylists} playlists using --user-map.`);
    } else {
      console.log('No --user-map supplied; skipped likes/playlists (re-run with --user-map after creating v2 users).');
    }
  } finally {
    src.close();
    dst.close();
  }
}

main();
