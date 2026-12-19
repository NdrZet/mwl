require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream');
const db = require('./database');

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '127.0.0.1';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const MUSIC_ROOT = process.env.MUSIC_ROOT ? fs.realpathSync(process.env.MUSIC_ROOT) : null;

function safeCompareSecret(input, expected) {
    if (typeof input !== 'string' || typeof expected !== 'string' || expected.length === 0) {
        return false;
    }
    const inputHash = crypto.createHash('sha256').update(input).digest();
    const expectedHash = crypto.createHash('sha256').update(expected).digest();
    return crypto.timingSafeEqual(inputHash, expectedHash);
}

function isWithinRoot(targetPath, rootDir) {
    if (!rootDir) return true;
    try {
        const real = fs.realpathSync(targetPath);
        return real === rootDir || real.startsWith(rootDir + path.sep);
    } catch {
        return false;
    }
}

const MIME_BY_EXT = {
    '.mp3': 'audio/mpeg',
    '.flac': 'audio/flac',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.aac': 'audio/aac',
};

const SAFE_COVER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : null;

app.use(cors(ALLOWED_ORIGINS ? { origin: ALLOWED_ORIGINS } : { origin: false }));
app.use(express.json({ limit: '1mb' }));

// Раздаем собранный веб-интерфейс (фронтенд)
app.use(express.static(path.join(__dirname, 'dist')));

// Serve static admin panel
app.use('/admin', express.static(path.join(__dirname, 'public', 'admin')));

// A simple endpoint to check if the server is running
app.get('/', (req, res) => {
    res.send('Omni Project Streaming Server is running!');
});

app.post('/api/admin/verify', (req, res) => {
    const adminPassword = req.body?.adminPassword;
    if (safeCompareSecret(adminPassword, ADMIN_PASSWORD)) {
        res.json({ success: true });
    } else {
        res.status(403).json({ error: 'Incorrect password' });
    }
});

// Proxy for TheAudioDB to allow Web version to get artist banners
app.get('/api/artist', async (req, res) => {
    try {
        const artistName = req.query.name;
        if (!artistName) return res.status(400).json({ error: 'Missing name' });
        
        // Dynamically import node-fetch if using older Node (Node 18+ has built-in fetch)
        const response = await fetch(`https://www.theaudiodb.com/api/v1/json/2/search.php?s=${encodeURIComponent(artistName)}`);
        if (!response.ok) return res.status(500).json({ error: 'Failed to fetch from AudioDB' });
        
        const data = await response.json();
        let artist = null;
        
        if (data?.artists?.length > 0) {
            artist = data.artists.find(a => a.strArtist && a.strArtist.toLowerCase() === artistName.toLowerCase());
            if (!artist) artist = data.artists[0];
        }

        if (!artist) return res.json(null);
        
        res.json({
            banner: artist.strArtistFanart || artist.strArtistBanner || artist.strArtistWideThumb || null,
            thumb: artist.strArtistThumb || null,
            biographyEN: artist.strBiographyEN || null,
            biographyRU: artist.strBiographyRU || null,
            genre: artist.strGenre || null,
        });
    } catch (e) {
        console.error('Artist info error:', e);
        res.status(500).json({ error: e.message });
    }
});

// Proxy for getting lyrics
app.get('/api/lyrics', async (req, res) => {
    try {
    const filePath = req.query.path;
    if (typeof filePath !== 'string' || !filePath || !isWithinRoot(filePath, MUSIC_ROOT) || !fs.existsSync(filePath)) return res.json(null);
        
        // 1. Try .lrc file
        try {
            const lrcPath = filePath.replace(/\.[^/.]+$/, "") + ".lrc";
            if (fs.existsSync(lrcPath)) {
                return res.json(fs.readFileSync(lrcPath, 'utf8'));
            }
        } catch (e) {}

        // 2. Try ID3 tags
        let title = '', artist = '', album = '', duration = 0;
        try {
            const musicMetadata = require('music-metadata');
            const metadata = await musicMetadata.parseFile(filePath);
            if (metadata.common.lyrics && metadata.common.lyrics.length > 0) {
                return res.json(metadata.common.lyrics.join('\n'));
            }
            title = metadata.common.title || '';
            artist = metadata.common.artist || '';
            album = metadata.common.album || '';
            duration = metadata.format?.duration || 0;
        } catch (e) {}

        // 3. Try lrclib.net
        if (title && artist) {
            try {
                const searchUrl = new URL('https://lrclib.net/api/get');
                searchUrl.searchParams.append('track_name', title);
                searchUrl.searchParams.append('artist_name', artist);
                if (album) searchUrl.searchParams.append('album_name', album);
                if (duration) searchUrl.searchParams.append('duration', Math.round(duration).toString());

                const lrclibRes = await fetch(searchUrl.toString(), {
                    headers: { 'User-Agent': 'mwl-player/1.0.0 (https://github.com/your-repo)' }
                });
                if (lrclibRes.ok) {
                    const data = await lrclibRes.json();
                    if (data.syncedLyrics) return res.json(data.syncedLyrics);
                    if (data.plainLyrics) return res.json(data.plainLyrics);
                }
            } catch (e) {}
        }
        res.json(null);
    } catch (e) {
        console.error('Lyrics error:', e);
        res.json(null);
    }
});

// Proxy for Google Translate
app.post('/api/translate', async (req, res) => {
    try {
        const { text, targetLang = 'ru' } = req.body;
        if (!text) return res.json(null);

        const response = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${targetLang}&dt=t`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `q=${encodeURIComponent(text)}`
        });
        
        if (!response.ok) return res.json(null);
        const data = await response.json();
        
        if (data && data[0] && Array.isArray(data[0])) {
            const translatedText = data[0].map(segment => segment[0]).join('');
            return res.json(translatedText);
        }
        res.json(null);
    } catch (e) {
        console.error('Translate error:', e);
        res.json(null);
    }
});

app.post('/api/scan', async (req, res) => {
    const { folderPath, adminPassword } = req.body || {};

    if (!safeCompareSecret(adminPassword, ADMIN_PASSWORD)) {
        return res.status(403).json({ error: 'Forbidden: Incorrect Admin Password' });
    }

    if (typeof folderPath !== 'string' || !folderPath || !isWithinRoot(folderPath, MUSIC_ROOT) || !fs.existsSync(folderPath)) {
        return res.status(400).json({ error: 'Invalid folder path.' });
    }

    try {
        const musicMetadata = await import('music-metadata');
        
        let audioFiles = [];
        const walkDirSync = (dir) => {
            const files = fs.readdirSync(dir);
            for (const file of files) {
                const fullPath = path.join(dir, file);
                const stat = fs.statSync(fullPath);
                if (stat.isDirectory()) {
                    walkDirSync(fullPath);
                } else {
                    const ext = path.extname(file).toLowerCase();
                    if (['.mp3','.wav','.ogg','.m4a','.flac','.aac'].includes(ext)) {
                        audioFiles.push(fullPath);
                    }
                }
            }
        };
        
        walkDirSync(folderPath);

        const insertTrack = db.prepare(`
            INSERT INTO tracks (id, title, artist, album, duration, cover, path)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(path) DO UPDATE SET
                title = excluded.title,
                artist = excluded.artist,
                album = excluded.album,
                duration = excluded.duration,
                cover = excluded.cover
        `);

        // Get existing tracks by path to preserve IDs
        const existingTracks = db.prepare('SELECT path, id FROM tracks').all();
        const pathMap = new Map();
        for (const t of existingTracks) {
            pathMap.set(t.path, t.id);
        }

        const CHUNK_SIZE = 50;
        let totalAdded = 0;

        for (let i = 0; i < audioFiles.length; i += CHUNK_SIZE) {
            const chunk = audioFiles.slice(i, i + CHUNK_SIZE);
            const parsedData = [];

            // Parse metadata asynchronously outside the SQLite transaction
            for (const filePath of chunk) {
                try {
                    const metadata = await musicMetadata.parseFile(filePath, { skipCovers: true });
                    const common = metadata.common;
                    
                    const title = common.title || path.basename(filePath, path.extname(filePath));
                    const artist = common.artist || (Array.isArray(common.artists) ? common.artists[0] : undefined) || 'Unknown Artist';
                    const album = common.album || 'Unknown Album';
                    const duration = metadata?.format?.duration || 0;
                    
                    const trackId = pathMap.get(filePath) || ('track_' + crypto.randomUUID());
                    const cover = `/api/cover?path=${encodeURIComponent(filePath)}`;
                    
                    parsedData.push({ trackId, title, artist, album, duration, cover, filePath });
                } catch (e) {
                    console.error(`Error parsing ${filePath}:`, e.message);
                }
            }

            // Insert into DB synchronously
            db.transaction((data) => {
                for (const item of data) {
                    insertTrack.run(item.trackId, item.title, item.artist, item.album, item.duration, item.cover, item.filePath);
                }
            })(parsedData);
            
            totalAdded += parsedData.length;
            console.log(`Processed ${i + chunk.length}/${audioFiles.length} files...`);
        }

        res.json({ success: true, count: totalAdded });
    } catch (e) {
        console.error('Scan failed:', e);
        res.status(500).json({ error: e.message });
    }
});

// --- NEW SQLITE API ENDPOINTS ---

app.get('/api/tracks', (req, res) => {
    try {
        const tracks = db.prepare('SELECT * FROM tracks').all();
        // Rename 'title' back to 'name' for frontend compatibility
        const formattedTracks = tracks.map(t => ({...t, name: t.title}));
        res.json(formattedTracks);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/users/:uid/likes', (req, res) => {
    try {
        const likes = db.prepare('SELECT trackId FROM likes WHERE uid = ?').all(req.params.uid);
        res.json(likes.map(l => l.trackId));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/users/:uid/likes', (req, res) => {
    const { trackId, action } = req.body; // action: 'add' or 'remove'
    try {
        if (action === 'add') {
            db.prepare('INSERT OR IGNORE INTO likes (uid, trackId) VALUES (?, ?)').run(req.params.uid, trackId);
        } else {
            db.prepare('DELETE FROM likes WHERE uid = ? AND trackId = ?').run(req.params.uid, trackId);
        }
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/users/:uid/playlists', (req, res) => {
    try {
        const playlists = db.prepare('SELECT * FROM playlists WHERE uid = ?').all(req.params.uid);
        res.json(playlists.map(p => ({...p, tracks: JSON.parse(p.tracks)})));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/users/:uid/playlists', (req, res) => {
    const { id, name, tracks } = req.body; 
    try {
        db.prepare('INSERT OR REPLACE INTO playlists (id, uid, name, tracks, createdAt) VALUES (?, ?, ?, ?, ?)')
          .run(id, req.params.uid, name, JSON.stringify(tracks || []), new Date().toISOString());
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/users/:uid/playlists/:id', (req, res) => {
    try {
        db.prepare('DELETE FROM playlists WHERE uid = ? AND id = ?').run(req.params.uid, req.params.id);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});
// Simple concurrency queue to prevent EMFILE (too many open files)
const parseQueue = [];
let activeParses = 0;
const MAX_CONCURRENT = 10;
let musicMetadataModule = null;

const parseFileConcurrently = (filePath) => {
    return new Promise((resolve, reject) => {
        const task = async () => {
            activeParses++;
            try {
                if (!musicMetadataModule) {
                    musicMetadataModule = await import('music-metadata');
                }
                const metadata = await musicMetadataModule.parseFile(filePath);
                resolve(metadata);
            } catch (e) {
                reject(e);
            } finally {
                activeParses--;
                if (parseQueue.length > 0) {
                    const nextTask = parseQueue.shift();
                    nextTask();
                }
            }
        };
        if (activeParses < MAX_CONCURRENT) {
            task();
        } else {
            parseQueue.push(task);
        }
    });
};

// Endpoint to fetch cover image on the fly
app.get('/api/cover', async (req, res) => {
    const filePath = req.query.path;
    if (typeof filePath !== 'string' || !filePath || !isWithinRoot(filePath, MUSIC_ROOT) || !fs.existsSync(filePath)) {
        return res.status(404).send('Not found');
    }
    try {
        const metadata = await parseFileConcurrently(filePath);
        if (metadata.common.picture && metadata.common.picture.length > 0) {
            const pic = metadata.common.picture[0];
            if (SAFE_COVER_MIMES.has(pic.format)) {
                res.set('X-Content-Type-Options', 'nosniff');
                res.set('Content-Type', pic.format);
                return res.send(pic.data);
            }
        }
        
        // Fallback to folder covers
        const dir = path.dirname(filePath);
        const possibleCovers = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg'];
        for (const coverName of possibleCovers) {
            const coverPath = path.join(dir, coverName);
            if (fs.existsSync(coverPath)) {
                return res.sendFile(coverPath);
            }
        }

        res.status(404).send('No cover');
    } catch (e) {
        console.error(`Error reading cover for ${filePath}:`, e.message);
        res.status(500).send('Error reading cover');
    }
});

// Endpoint to stream audio files with Range support (for seeking)
app.get('/stream', (req, res) => {
    const filePath = req.query.path;
    if (typeof filePath !== 'string' || !filePath || !isWithinRoot(filePath, MUSIC_ROOT)) {
        return res.status(404).send('File not found');
    }

    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch {
        return res.status(404).send('File not found');
    }
    if (!stat.isFile()) {
        return res.status(404).send('File not found');
    }

    const fileSize = stat.size;
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
    const range = req.headers.range;

    if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (match[1] === '' && match[2] === '')) {
            res.set('Content-Range', `bytes */${fileSize}`);
            return res.status(416).send('Requested range not satisfiable');
        }

        let start;
        let end;
        if (match[1] === '') {
            const suffixLen = parseInt(match[2], 10);
            if (!Number.isFinite(suffixLen) || suffixLen <= 0 || fileSize === 0) {
                res.set('Content-Range', `bytes */${fileSize}`);
                return res.status(416).send('Requested range not satisfiable');
            }
            start = Math.max(0, fileSize - suffixLen);
            end = fileSize - 1;
        } else {
            start = parseInt(match[1], 10);
            end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
        }

        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
            res.set('Content-Range', `bytes */${fileSize}`);
            return res.status(416).send('Requested range not satisfiable');
        }

        const chunksize = (end - start) + 1;
        const head = {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunksize,
            'Content-Type': contentType,
        };
        res.writeHead(206, head);
        pipeline(fs.createReadStream(filePath, { start, end }), res, () => {});
    } else {
        const head = {
            'Accept-Ranges': 'bytes',
            'Content-Length': fileSize,
            'Content-Type': contentType,
        };
        res.writeHead(200, head);
        pipeline(fs.createReadStream(filePath), res, () => {});
    }
});

app.all('/api/*', (req, res) => {
    res.status(404).json({ error: 'Not found' });
});

// Fallback for React Router
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

const server = app.listen(PORT, HOST, () => {
    console.log(`Streaming server listening on http://${HOST}:${PORT}/`);
    console.log(`Admin Panel available at http://${HOST}:${PORT}/admin`);
});

function shutdown() {
    server.close(() => {
        db.close();
        process.exit(0);
    });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
