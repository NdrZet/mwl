package com.mwl.music.data

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

private class FakeSessionBacking(initial: StoredSession? = null) : SessionBacking {
    private val gen = AtomicLong(0L)
    @Volatile
    private var session: StoredSession? = initial

    override fun get(): StoredSession? = session

    override fun generation(): Long = gen.get()

    @Synchronized
    override fun save(
        serverUrl: String,
        tokens: AuthTokensResponse,
        expectedGeneration: Long?
    ): Boolean {
        if (expectedGeneration != null && gen.get() != expectedGeneration) {
            return false
        }
        gen.incrementAndGet()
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

    @Synchronized
    override fun clear(expectedGeneration: Long?) {
        if (expectedGeneration != null && gen.get() != expectedGeneration) {
            return
        }
        gen.incrementAndGet()
        session = null
    }
}

class AuthTokenManagerTest {
    private lateinit var server: MockWebServer
    private lateinit var serverUrl: String

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        serverUrl = server.url("/").toString()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    private fun tokensJson(access: String, refresh: String, expiresIn: Int = 900): String =
        """
        {
          "user": {
            "id": "u1",
            "username": "alice",
            "role": "member",
            "isActive": true,
            "createdAt": "2026-01-01T00:00:00Z"
          },
          "accessToken": "$access",
          "refreshToken": "$refresh",
          "expiresIn": $expiresIn
        }
        """.trimIndent()

    private fun expiredSession(access: String = "old-access", refresh: String = "old-refresh"): StoredSession =
        StoredSession(
            serverUrl = serverUrl,
            accessToken = access,
            refreshToken = refresh,
            accessExpiresAtEpochMs = System.currentTimeMillis() - 10_000L,
            username = "alice",
            role = "member"
        )

    private fun validSession(access: String = "valid-access", refresh: String = "refresh-1"): StoredSession =
        StoredSession(
            serverUrl = serverUrl,
            accessToken = access,
            refreshToken = refresh,
            accessExpiresAtEpochMs = System.currentTimeMillis() + 600_000L,
            username = "alice",
            role = "member"
        )

    @Test
    fun concurrentForceRefreshUsesSingleFlightAndReusesNewToken() {
        val refreshCalls = AtomicInteger(0)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return if (request.path == "/api/v1/auth/refresh") {
                    refreshCalls.incrementAndGet()
                    Thread.sleep(150)
                    MockResponse().setResponseCode(200).setBody(tokensJson("new-access", "new-refresh"))
                } else {
                    MockResponse().setResponseCode(404)
                }
            }
        }

        val store = FakeSessionBacking(validSession(access = "stale-access"))
        val manager = AuthTokenManager(store)

        val pool = Executors.newFixedThreadPool(4)
        val start = CountDownLatch(1)
        val results = (0 until 4).map {
            pool.submit<String?> {
                start.await()
                manager.getValidAccessToken(forceRefresh = true, failedAccessToken = "stale-access")
            }
        }
        start.countDown()
        val values = results.map { it.get(5, TimeUnit.SECONDS) }
        pool.shutdownNow()

        assertEquals(1, refreshCalls.get())
        assertTrue(values.all { it == "new-access" })
        assertEquals("new-refresh", store.get()?.refreshToken)
    }

    @Test
    fun logoutDuringRefreshDoesNotResurrectSession() {
        val enteredRefresh = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                enteredRefresh.countDown()
                releaseRefresh.await(5, TimeUnit.SECONDS)
                return MockResponse().setResponseCode(200).setBody(tokensJson("resurrected", "r2"))
            }
        }

        val store = FakeSessionBacking(expiredSession())
        val manager = AuthTokenManager(store)

        val executor = Executors.newSingleThreadExecutor()
        val future = executor.submit<String?> {
            manager.getValidAccessToken(forceRefresh = true, failedAccessToken = "old-access")
        }

        assertTrue(enteredRefresh.await(5, TimeUnit.SECONDS))
        store.clear()
        releaseRefresh.countDown()

        assertNull(future.get(5, TimeUnit.SECONDS))
        assertNull(store.get())
        executor.shutdownNow()
    }

    @Test
    fun refresh401ClearsSessionAndInvokesCallback() {
        server.enqueue(MockResponse().setResponseCode(401).setBody("""{"error":{"code":"UNAUTHORIZED","message":"Expired"}}"""))
        val expiredCount = AtomicInteger(0)
        val store = FakeSessionBacking(expiredSession())
        val manager = AuthTokenManager(store, onSessionExpired = { expiredCount.incrementAndGet() })

        val token = manager.getValidAccessToken(forceRefresh = true, failedAccessToken = "old-access")
        assertNull(token)
        assertNull(store.get())
        assertEquals(1, expiredCount.get())
    }

    @Test
    fun refresh500PreservesSessionAndReturnsNull() {
        server.enqueue(MockResponse().setResponseCode(500).setBody("Internal error"))
        val expiredCount = AtomicInteger(0)
        val initial = expiredSession()
        val store = FakeSessionBacking(initial)
        val manager = AuthTokenManager(store, onSessionExpired = { expiredCount.incrementAndGet() })

        val token = manager.getValidAccessToken(forceRefresh = true, failedAccessToken = "old-access")
        assertNull(token)
        assertNotNull(store.get())
        assertEquals("old-refresh", store.get()?.refreshToken)
        assertEquals(0, expiredCount.get())
    }

    @Test
    fun authHeaderInterceptorScopesBearerStrictlyToServerOrigin() {
        val foreignServer = MockWebServer()
        foreignServer.start()
        try {
            server.enqueue(MockResponse().setResponseCode(200).setBody("ok"))
            server.enqueue(MockResponse().setResponseCode(200).setBody("ok"))
            foreignServer.enqueue(MockResponse().setResponseCode(200).setBody("ok"))

            val store = FakeSessionBacking(validSession(access = "secret-jwt"))
            val manager = AuthTokenManager(store)
            val client = OkHttpClient.Builder()
                .addInterceptor(AuthHeaderInterceptor(manager))
                .build()

            client.newCall(Request.Builder().url("${serverUrl}api/v1/tracks").build()).execute().close()
            client.newCall(Request.Builder().url("${serverUrl}api/v1/auth/login").build()).execute().close()
            client.newCall(Request.Builder().url(foreignServer.url("/api/v1/tracks")).build()).execute().close()

            val serverReq = server.takeRequest()
            val loginReq = server.takeRequest()
            val foreignReq = foreignServer.takeRequest()

            assertEquals("Bearer secret-jwt", serverReq.getHeader("Authorization"))
            assertNull(loginReq.getHeader("Authorization"))
            assertNull(foreignReq.getHeader("Authorization"))
        } finally {
            foreignServer.shutdown()
        }
    }

    @Test
    fun authenticatorRetriesWithRefreshedTokenAndSkipsForeignOrigin() {
        val foreignServer = MockWebServer()
        foreignServer.start()
        try {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    return when (request.path) {
                        "/api/v1/auth/refresh" ->
                            MockResponse().setResponseCode(200).setBody(tokensJson("fresh-token", "new-refresh"))
                        "/api/v1/tracks" ->
                            if (request.getHeader("Authorization") == "Bearer fresh-token") {
                                MockResponse().setResponseCode(200).setBody("ok")
                            } else {
                                MockResponse().setResponseCode(401)
                            }
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            }
            foreignServer.enqueue(MockResponse().setResponseCode(401))

            val store = FakeSessionBacking(validSession(access = "stale-token"))
            val manager = AuthTokenManager(store)
            val client = OkHttpClient.Builder()
                .addInterceptor(AuthHeaderInterceptor(manager))
                .authenticator(TokenRefreshAuthenticator(manager))
                .build()

            client.newCall(Request.Builder().url("${serverUrl}api/v1/tracks").build()).execute().use { res ->
                assertEquals(200, res.code)
            }
            client.newCall(Request.Builder().url(foreignServer.url("/protected")).build()).execute().use { res ->
                assertEquals(401, res.code)
            }
        } finally {
            foreignServer.shutdown()
        }
    }
}
