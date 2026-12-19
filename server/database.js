const Database = require('better-sqlite3');
const path = require('path');

// Create or open the database file
const dbPath = path.join(__dirname, 'database.sqlite');
const dbOptions = process.env.DEBUG_SQL === '1' ? { verbose: console.log } : {};
const db = new Database(dbPath, dbOptions);

// Enable foreign keys and WAL mode
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// Initialize tables
function initDb() {
    db.exec(`
        CREATE TABLE IF NOT EXISTS tracks (
            id TEXT PRIMARY KEY,
            title TEXT,
            artist TEXT,
            album TEXT,
            duration INTEGER,
            cover TEXT,
            path TEXT UNIQUE
        );

        CREATE TABLE IF NOT EXISTS likes (
            uid TEXT,
            trackId TEXT,
            PRIMARY KEY (uid, trackId),
            FOREIGN KEY (trackId) REFERENCES tracks(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS playlists (
            id TEXT PRIMARY KEY,
            uid TEXT,
            name TEXT,
            tracks TEXT, -- Stored as JSON array of track IDs
            createdAt TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_playlists_uid ON playlists(uid);
        CREATE INDEX IF NOT EXISTS idx_likes_trackId ON likes(trackId);
    `);
    console.log('SQLite Database initialized successfully.');
}

initDb();

module.exports = db;
