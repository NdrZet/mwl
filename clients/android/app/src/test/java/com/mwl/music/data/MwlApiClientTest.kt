package com.mwl.music.data

import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

private class InMemorySessionStore : SessionBacking {
    @Volatile
    private var session: StoredSession? = null
    private var gen = 0L

    override fun get(): StoredSession? = session
    override fun generation(): Long = gen

    override fun save(
        serverUrl: String,
        tokens: AuthTokensResponse,
        expectedGeneration: Long?
    ): Boolean {
        if (expectedGeneration != null && gen != expectedGeneration) return false
        gen++
        session = StoredSession(
            serverUrl = MwlApiClient.normalizeBaseUrl(serverUrl),
            accessToken = tokens.accessToken,
            refreshToken = tokens.refreshToken,
            accessExpiresAtEpochMs = System.currentTimeMillis() + (tokens.expiresIn * 1000L),
            username = tokens.user.username,
            role = tokens.user.role
        )
        return true
    }

    override fun clear(expectedGeneration: Long?) {
        if (expectedGeneration != null && gen != expectedGeneration) return
        gen++
        session = null
    }
}

class MwlApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var store: InMemorySessionStore
    private lateinit var client: MwlApiClient

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        store = InMemorySessionStore()
        client = MwlApiClient(OkHttpClient(), store)
        client.baseUrl = server.url("/").toString()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun normalizeBaseUrlValidatesAndFormatsCleanly() {
        assertEquals("https://music.example.com/", MwlApiClient.normalizeBaseUrl("https://music.example.com"))
        assertEquals("https://music.example.com/", MwlApiClient.normalizeBaseUrl("  https://music.example.com///  "))
        assertEquals("https://music.example.com/mwl/", MwlApiClient.normalizeBaseUrl("https://music.example.com/mwl?foo=1#bar"))
        assertEquals("http://192.168.1.5:8080/", MwlApiClient.normalizeBaseUrl("http://192.168.1.5:8080"))

        for (bad in listOf("", "   ", "ftp://example.com", "not-a-url")) {
            try {
                MwlApiClient.normalizeBaseUrl(bad)
                fail("Expected MwlApiException for '$bad'")
            } catch (ex: MwlApiException) {
                assertEquals("INVALID_URL", ex.errorCode)
            }
        }
    }

    @Test
    fun isCleartextServerDetectsHttpOnly() {
        assertTrue(MwlApiClient.isCleartextServer("http://10.0.0.2:3000"))
        assertFalse(MwlApiClient.isCleartextServer("https://music.example.com"))
        assertFalse(MwlApiClient.isCleartextServer("not-a-url"))
    }

    @Test
    fun urlResolversHandleLocalExternalAndProxiedCovers() {
        val base = server.url("/").toString()
        val local = TrackDto(id = "t1", title = "Local", coverHash = "abc123")
        assertEquals("${base}api/v1/tracks/t1/stream", client.resolveTrackStreamUrl(local))
        assertEquals("${base}api/v1/tracks/t1/cover?size=full", client.resolveCoverUrl(local, "full"))

        val noCover = TrackDto(id = "t2", title = "No Cover")
        assertNull(client.resolveCoverUrl(noCover))

        val extRelative = TrackDto(
            id = "ext:deezer:42",
            isExternal = true,
            provider = "deezer",
            externalId = "42",
            streamUrl = "/api/v1/discover/stream/deezer/42",
            coverUrl = "/api/v1/discover/cover?url=https%3A%2F%2Fcdn.dzcdn.net%2Fimg.jpg"
        )
        assertEquals("${base}api/v1/discover/stream/deezer/42", client.resolveTrackStreamUrl(extRelative))
        assertEquals(
            "${base}api/v1/discover/cover?url=https%3A%2F%2Fcdn.dzcdn.net%2Fimg.jpg",
            client.resolveCoverUrl(extRelative)
        )

        val extForeignCover = extRelative.copy(coverUrl = "https://cdn.dzcdn.net/cover.jpg")
        assertTrue(
            client.resolveCoverUrl(extForeignCover)!!
                .startsWith("${base}api/v1/discover/cover?url=")
        )
    }

    @Test
    fun getRadioParsesMixedLocalAndExternalTracks() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "seed": { "type": "track", "id": "local-1", "title": "Song Radio" },
                  "tracks": [
                    {
                      "id": "local-1",
                      "title": "Song One",
                      "artistId": "a1",
                      "artistName": "Artist One",
                      "albumId": "al1",
                      "albumTitle": "Album One",
                      "durationSec": 210.5,
                      "mimeType": "audio/flac",
                      "fileSize": 1000000,
                      "contentEtag": "etag1",
                      "coverHash": "hash1",
                      "isAvailable": true,
                      "isLiked": true,
                      "updatedAt": "2026-01-01T00:00:00Z"
                    },
                    {
                      "isExternal": true,
                      "externalId": "999",
                      "provider": "itunes",
                      "title": "Preview Cut",
                      "artist": "Ext Artist",
                      "album": "Ext Album",
                      "durationSec": 30,
                      "coverUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fis1-ssl.mzstatic.com%2Fimg.jpg",
                      "streamUrl": "/api/v1/discover/stream/itunes/999",
                      "isPreview": true,
                      "canImport": true
                    }
                  ]
                }
                """.trimIndent()
            )
        )

        val radio = client.getRadio(trackId = "local-1", limit = 10, includeExternal = true)
        assertEquals(2, radio.tracks.size)
        assertEquals("local-1", radio.tracks[0].id)
        assertFalse(radio.tracks[0].isExternal)
        assertEquals("ext:itunes:999", radio.tracks[1].id)
        assertTrue(radio.tracks[1].isExternal)
        assertEquals("Ext Artist", radio.tracks[1].artistName)
        assertEquals("Ext Album", radio.tracks[1].albumTitle)
        assertEquals("audio/mp4", radio.tracks[1].mimeType)
    }

    @Test
    fun parseErrorEnvelopeReturnsStructuredMwlApiException() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(401).setBody(
                """{"error":{"code":"UNAUTHORIZED","message":"Invalid username or password"}}"""
            )
        )

        try {
            client.login("alice", "wrong", "Pixel 9")
            fail("Expected MwlApiException")
        } catch (ex: MwlApiException) {
            assertEquals(401, ex.statusCode)
            assertEquals("UNAUTHORIZED", ex.errorCode)
            assertEquals("Invalid username or password", ex.message)
        }
    }

    @Test
    fun getTracksPageSendsCursorAndFilters() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "items": [
                    { "id": "t1", "title": "Track 1", "artistName": "A", "albumTitle": "Al", "durationSec": 100 }
                  ],
                  "nextCursor": "NTA"
                }
                """.trimIndent()
            )
        )

        val page = client.getTracksPage(
            limit = 50,
            cursor = "MjA",
            sort = "recent",
            artistId = "ar1",
            albumId = "al1",
            likedOnly = true
        )
        assertEquals(1, page.items.size)
        assertEquals("NTA", page.nextCursor)

        val recorded = server.takeRequest()
        val url = recorded.requestUrl!!
        assertEquals("/api/v1/tracks", url.encodedPath)
        assertEquals("50", url.queryParameter("limit"))
        assertEquals("MjA", url.queryParameter("cursor"))
        assertEquals("recent", url.queryParameter("sort"))
        assertEquals("ar1", url.queryParameter("artistId"))
        assertEquals("al1", url.queryParameter("albumId"))
        assertEquals("true", url.queryParameter("likedOnly"))
    }

    @Test
    fun loginAndUserMutationsHitExpectedEndpoints() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "user": { "id": "u1", "username": "alice", "role": "admin", "isActive": true, "createdAt": "2026-01-01T00:00:00Z" },
                  "accessToken": "acc",
                  "refreshToken": "ref",
                  "expiresIn": 900
                }
                """.trimIndent()
            )
        )
        server.enqueue(MockResponse().setResponseCode(204))
        server.enqueue(MockResponse().setResponseCode(204))
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """{"id":"pl1","name":"Favorites","description":"Best","trackCount":0,"createdAt":"2026-01-01","updatedAt":"2026-01-01"}"""
            )
        )
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"id":"pl1","trackCount":2,"deduplicatedCount":0,"updatedAt":"2026-01-02"}"""
            )
        )

        val auth = client.login("alice", "pw", "Pixel 9")
        assertEquals("acc", auth.accessToken)
        assertEquals("alice", store.get()?.username)

        client.setLike("t1", true)
        client.setLike("t1", false)
        val pl = client.createPlaylist("Favorites", "Best")
        assertEquals("pl1", pl.id)
        val updated = client.replacePlaylistTracks("pl1", listOf("t1", "t2"))
        assertEquals(2, updated.trackCount)

        assertEquals("POST", server.takeRequest().method)
        assertEquals("PUT", server.takeRequest().method)
        assertEquals("DELETE", server.takeRequest().method)
        assertEquals("POST", server.takeRequest().method)
        val replaceReq = server.takeRequest()
        assertEquals("PUT", replaceReq.method)
        assertEquals("/api/v1/me/playlists/pl1/tracks", replaceReq.path)
        assertTrue(replaceReq.body.readUtf8().contains("\"t1\""))
    }

    @Test
    fun unifiedSearchSendsQualityAndParsesMixedMeta() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "tracks": [
                    {
                      "id": "local-flac-1",
                      "title": "Lossless Cut",
                      "artistName": "Local Artist",
                      "albumTitle": "Local Album",
                      "durationSec": 200,
                      "mimeType": "audio/flac",
                      "isLossless": true,
                      "qualityLabel": "FLAC"
                    },
                    {
                      "id": "ext:deezer:555",
                      "title": "Stream Cut",
                      "artistId": "",
                      "artistName": "Catalog Artist",
                      "albumId": "",
                      "albumTitle": "Catalog Album",
                      "durationSec": 180,
                      "mimeType": "audio/mp4",
                      "isExternal": true,
                      "provider": "deezer",
                      "externalId": "555",
                      "streamUrl": "/api/v1/discover/stream/deezer/555",
                      "coverUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fcdn.dzcdn.net%2Fa.jpg",
                      "isLossless": false
                    }
                  ],
                  "albums": [
                    {
                      "id": "ext:deezer:77",
                      "title": "Ext Album",
                      "albumArtist": "Catalog Artist",
                      "coverUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fcdn.dzcdn.net%2Fb.jpg",
                      "isExternal": true,
                      "provider": "deezer",
                      "externalId": "77"
                    }
                  ],
                  "artists": [
                    {
                      "id": "ext:deezer:88",
                      "name": "Catalog Artist",
                      "thumbUrl": "/api/v1/discover/cover?url=https%3A%2F%2Fcdn.dzcdn.net%2Fc.jpg",
                      "isExternal": true,
                      "provider": "deezer",
                      "externalId": "88"
                    }
                  ],
                  "meta": {
                    "quality": "flac",
                    "includeExternal": true,
                    "externalIncluded": false,
                    "losslessExternalAvailable": false
                  }
                }
                """.trimIndent()
            )
        )

        val res = client.search(
            query = "cut",
            limit = 30,
            includeExternal = true,
            quality = "flac"
        )
        assertEquals(2, res.tracks.size)
        assertTrue(res.tracks[0].isLossless)
        assertEquals("FLAC", res.tracks[0].qualityLabel)
        assertTrue(res.tracks[1].isExternal)
        assertEquals("ext:deezer:555", res.tracks[1].resolvedId)
        assertEquals("ext:deezer:77", res.albums[0].id)
        assertTrue(res.albums[0].isExternal)
        assertEquals("ext:deezer:88", res.artists[0].id)
        assertTrue(res.artists[0].isExternal)
        assertEquals("flac", res.meta?.quality)
        assertFalse(res.meta?.losslessExternalAvailable ?: true)

        val recorded = server.takeRequest()
        val url = recorded.requestUrl!!
        assertEquals("/api/v1/search", url.encodedPath)
        assertEquals("cut", url.queryParameter("q"))
        assertEquals("30", url.queryParameter("limit"))
        assertEquals("true", url.queryParameter("includeExternal"))
        assertEquals("flac", url.queryParameter("quality"))
    }

    @Test
    fun resolveExternalTrackPostsPayloadAndParsesPersistedTrack() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(201).setBody(
                """
                {
                  "track": {
                    "id": "local-persisted-9",
                    "title": "Saved Song",
                    "artistId": "ar-9",
                    "artistName": "Saved Artist",
                    "albumId": "al-9",
                    "albumTitle": "Saved Album",
                    "durationSec": 215,
                    "mimeType": "audio/flac",
                    "isLiked": true,
                    "isLossless": true,
                    "isExternal": false
                  },
                  "persisted": true,
                  "existed": false,
                  "quality": "flac"
                }
                """.trimIndent()
            )
        )

        val res = client.resolveExternalTrack(
            ResolveExternalRequestDto(
                provider = "deezer",
                externalId = "42",
                title = "Saved Song",
                artist = "Saved Artist",
                like = true,
                playlistId = "pl-1"
            )
        )
        assertTrue(res.persisted)
        assertFalse(res.existed)
        assertEquals("flac", res.quality)
        assertEquals("local-persisted-9", res.track.id)
        assertTrue(res.track.isLiked)
        assertTrue(res.track.isLossless)

        val recorded = server.takeRequest()
        assertEquals("POST", recorded.method)
        assertEquals("/api/v1/tracks/resolve-external", recorded.path)
        val body = recorded.body.readUtf8()
        assertTrue(body.contains("\"provider\":\"deezer\""))
        assertTrue(body.contains("\"externalId\":\"42\""))
        assertTrue(body.contains("\"like\":true"))
        assertTrue(body.contains("\"playlistId\":\"pl-1\""))
    }

    @Test
    fun discoverCapabilitiesParsesLosslessAndAutoPersistFields() = runTest {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """
                {
                  "enabled": true,
                  "providers": ["deezer", "itunes"],
                  "canFullStream": true,
                  "canPreviewStream": true,
                  "canImport": true,
                  "importerAvailable": true,
                  "importRootConfigured": true,
                  "autoPersistStreams": true,
                  "flacOnlySearch": true,
                  "losslessProviders": ["slskd"],
                  "losslessExternalAvailable": true
                }
                """.trimIndent()
            )
        )

        val caps = client.getDiscoverCapabilities()
        assertTrue(caps.autoPersistStreams)
        assertTrue(caps.flacOnlySearch)
        assertTrue(caps.losslessExternalAvailable)
        assertEquals(listOf("slskd"), caps.losslessProviders)
    }

    @Test
    fun externalTrackDtoPreservesLosslessMetadata() {
        val dto = ExternalTrackDto(
            externalId = "123",
            provider = "deezer",
            title = "Studio Master",
            artistName = "Band",
            isPreview = false,
            isLossless = true,
            qualityLabel = "24-bit FLAC",
            mimeType = "audio/flac"
        ).toTrackDto()

        assertEquals("ext:deezer:123", dto.resolvedId)
        assertEquals("audio/flac", dto.mimeType)
        assertTrue(dto.isLossless)
        assertEquals("24-bit FLAC", dto.qualityLabel)
        assertTrue(AudioFormatters.isLossless(dto))
        assertEquals("24-bit FLAC", AudioFormatters.formatQualityBadge(dto))
    }
}
