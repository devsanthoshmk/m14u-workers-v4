package dev.m14u.app

import androidx.media3.common.C
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketTimeoutException

class PlaybackServiceSaavnTest {
    @Test
    fun parseSaavnAudioOriginAcceptsValidPublicHttpsPort443Origins() {
        assertEquals(
            "https://m14u-jiosaavn.onrender.com",
            PlaybackService.parseSaavnAudioOrigin("https://m14u-jiosaavn.onrender.com"),
        )
        assertEquals(
            "https://m14u-jiosaavn.onrender.com",
            PlaybackService.parseSaavnAudioOrigin("  https://m14u-jiosaavn.onrender.com:443  "),
        )
    }

    @Test
    fun parseSaavnAudioOriginRejectsUnsafeOrNonOriginUrls() {
        val invalidOrigins = listOf(
            "",
            "   ",
            "http://m14u-jiosaavn.onrender.com",
            "https://m14u-jiosaavn.onrender.com:8443",
            "https://m14u-jiosaavn.onrender.com/api/audio",
            "https://m14u-jiosaavn.onrender.com?foo=bar",
            "https://m14u-jiosaavn.onrender.com#frag",
            "https://user:pass@m14u-jiosaavn.onrender.com",
            "https://localhost",
            "https://localhost.",
            "https://127.0.0.1",
            "https://10.0.0.1",
            "https://172.16.0.1",
            "https://192.168.1.1",
            "https://[::1]",
            "https://m14u-jiosaavn.onrender.com.",
        )
        for (origin in invalidOrigins) {
            assertNull("Expected null for $origin", PlaybackService.parseSaavnAudioOrigin(origin))
        }
    }

    @Test
    fun buildJioSaavnStreamUrlConstructsSafeEndpointAndRejectsInvalidInputs() {
        assertEquals(
            "https://m14u-jiosaavn.onrender.com/api/audio/abc_123-XYZ",
            PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com", "jiosaavn:abc_123-XYZ"),
        )
        assertEquals(
            "https://m14u-jiosaavn.onrender.com/api/audio/abc_123-XYZ",
            PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com", "abc_123-XYZ"),
        )

        assertNull(PlaybackService.buildJioSaavnStreamUrl("http://m14u-jiosaavn.onrender.com", "jiosaavn:abc_123"))
        assertNull(PlaybackService.buildJioSaavnStreamUrl("https://127.0.0.1", "jiosaavn:abc_123"))
        assertNull(PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com/path", "jiosaavn:abc_123"))
        assertNull(PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com", ""))
        assertNull(PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com", "jiosaavn:"))
        assertNull(PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com", "jiosaavn:../etc/passwd"))
        assertNull(PlaybackService.buildJioSaavnStreamUrl("https://m14u-jiosaavn.onrender.com", "a/b"))
    }

    @Test
    fun buildJioSaavnStreamUrlsOrdersPrimaryBeforeFallbackAndDeduplicates() {
        assertEquals(
            listOf(
                "https://m14u-jiosaavn.vercel.app/api/audio/abc_123",
                "https://m14u-jiosaavn.onrender.com/api/audio/abc_123",
            ),
            PlaybackService.buildJioSaavnStreamUrls(
                "https://m14u-jiosaavn.vercel.app",
                "https://m14u-jiosaavn.onrender.com",
                "jiosaavn:abc_123",
            ),
        )
        assertEquals(
            listOf("https://m14u-jiosaavn.vercel.app/api/audio/abc_123"),
            PlaybackService.buildJioSaavnStreamUrls(
                "https://m14u-jiosaavn.vercel.app",
                "https://m14u-jiosaavn.vercel.app",
                "abc_123",
            ),
        )
        assertEquals(
            listOf("https://m14u-jiosaavn.onrender.com/api/audio/abc_123"),
            PlaybackService.buildJioSaavnStreamUrls(
                "http://invalid.example",
                "https://m14u-jiosaavn.onrender.com",
                "abc_123",
            ),
        )
        assertEquals(
            listOf("https://m14u-jiosaavn.onrender.com/api/audio/abc_123"),
            PlaybackService.buildJioSaavnStreamUrls(
                "https://m14u-jiosaavn.vercel.app",
                "https://m14u-jiosaavn.onrender.com",
                "jiosaavn:abc_123",
                excludeUrl = "https://m14u-jiosaavn.vercel.app/api/audio/abc_123",
            ),
        )
        assertTrue(
            PlaybackService.isFallbackAudioUrl(
                "https://m14u-jiosaavn.onrender.com/api/audio/abc_123",
                "https://m14u-jiosaavn.vercel.app",
                "https://m14u-jiosaavn.onrender.com",
            ),
        )
        assertFalse(
            PlaybackService.isFallbackAudioUrl(
                "https://m14u-jiosaavn.vercel.app/api/audio/abc_123",
                "https://m14u-jiosaavn.vercel.app",
                "https://m14u-jiosaavn.onrender.com",
            ),
        )
    }

    @Test
    fun loadErrorHandlingPolicyAllowsOneTransientRetryForUnprimedSaavnAndStopsOnTerminalOrSecondFailure() {
        val registry = PlaybackSourceRegistry(maxRetriesPerLoad = 1)
        registry.replaceQueue(
            generation = 1L,
            items = listOf(QueueEntryDescriptor("q1", ResolverKey("jiosaavn", "jiosaavn:abc_123"))),
        )
        val policy = PlaybackService.createLoadErrorHandlingPolicy(registry)
        assertEquals(1, policy.getMinimumLoadableRetryCount(C.DATA_TYPE_MEDIA))

        // Unprimed jiosaavn: 1st transient IOException consumes the 1 retry and allows retrying;
        // 2nd transient IOException sees budget exhausted and returns false (C.TIME_UNSET).
        assertTrue(registry.hasRetryRemaining("q1", 1L))
        assertTrue(
            PlaybackService.shouldRetryLoadError(
                error = IOException("timeout"),
                scheme = PlaybackSourceRegistry.RESOLVE_SCHEME,
                queueId = "q1",
                registry = registry,
            ),
        )
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        assertFalse(
            PlaybackService.shouldRetryLoadError(
                error = IOException("timeout"),
                scheme = PlaybackSourceRegistry.RESOLVE_SCHEME,
                queueId = "q1",
                registry = registry,
            ),
        )

        // TerminalPlaybackIOException (e.g. invalid ID/origin or exhausted pre-resolved budget) gets 0 retries.
        registry.resetRetryBudget("q1", 1L)
        assertTrue(registry.hasRetryRemaining("q1", 1L))
        assertFalse(
            PlaybackService.shouldRetryLoadError(
                error = PlaybackService.TerminalPlaybackIOException("invalid track id"),
                scheme = PlaybackSourceRegistry.RESOLVE_SCHEME,
                queueId = "q1",
                registry = registry,
            ),
        )
        // Terminal error does not consume the retry budget needlessly; pre-resolved fallback consuming it blocks further retries.
        assertTrue(registry.tryConsumeRetry("q1", 1L))
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        assertFalse(
            PlaybackService.shouldRetryLoadError(
                error = IOException("timeout"),
                scheme = PlaybackSourceRegistry.RESOLVE_SCHEME,
                queueId = "q1",
                registry = registry,
            ),
        )
    }

    @Test
    fun socketTimeoutIsNotTreatedAsCancellationAndPreservesTimeoutCause() {
        val socketTimeout = SocketTimeoutException("connect timed out")
        assertFalse(PlaybackService.isCancellationException(socketTimeout))
        assertTrue(PlaybackService.isCancellationException(InterruptedIOException("cancelled")))

        val wrapped = PlaybackService.TerminalPlaybackIOException("exhausted", socketTimeout)
        assertTrue(PlaybackService.hasTimeoutCause(wrapped))
        assertFalse(PlaybackService.hasTimeoutCause(IOException("bad status")))
    }

    @Test
    fun sessionTrackerPinsOriginAcrossExpiryAndRefreshAndRequiresForwardProgressToResetBudget() {
        var nowMs = 1_000L
        val registry = PlaybackSourceRegistry(clockMs = { nowMs }, maxRetriesPerLoad = 1)
        val key = ResolverKey("jiosaavn", "jiosaavn:abc_123")
        registry.replaceQueue(
            generation = 1L,
            items = listOf(QueueEntryDescriptor("q1", key)),
        )
        val tracker = PlaybackService.JioSaavnSessionTracker(registry, sustainedProgressBytes = 1024L)

        // Small reads below threshold do NOT replenish consumed retry budget.
        assertTrue(registry.tryConsumeRetry("q1", 1L))
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        tracker.beginOpen("q1", 1L, openPosition = 0L)
        tracker.recordRead(256)
        tracker.recordRead(256)
        assertFalse(registry.hasRetryRemaining("q1", 1L))

        // Sustained forward progress (>= 1024 bytes past previous max 0) replenishes retry budget.
        tracker.recordRead(512)
        assertTrue(registry.hasRetryRemaining("q1", 1L))
        tracker.clearOpen()

        // Rereading the SAME 1024 bytes from position 0 on a retry must NOT replenish the budget again.
        assertTrue(registry.tryConsumeRetry("q1", 1L))
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        tracker.beginOpen("q1", 1L, openPosition = 0L)
        tracker.recordRead(1024)
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        // Advancing another 1024 bytes past prevMax (to 2048) DOES replenish.
        tracker.recordRead(1024)
        assertTrue(registry.hasRetryRemaining("q1", 1L))
        tracker.clearOpen()

        // Forward seek to 1 MiB followed by a tiny 64-byte read must NOT replenish retry budget.
        assertTrue(registry.tryConsumeRetry("q1", 1L))
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        tracker.beginOpen("q1", 1L, openPosition = 1_048_576L)
        tracker.recordRead(64)
        assertFalse(registry.hasRetryRemaining("q1", 1L))
        tracker.recordRead(960)
        assertTrue(registry.hasRetryRemaining("q1", 1L))
        tracker.clearOpen()

        // Playback starts on Render and caches Render in registry; then source expires and refresh injects Vercel.
        val renderUrl = "https://m14u-jiosaavn.onrender.com/api/audio/abc_123"
        val vercelUrl = "https://m14u-jiosaavn.vercel.app/api/audio/abc_123"
        tracker.pinUrl("q1", 1L, renderUrl)
        registry.cacheNativeResolvedSource("q1", 1L, key, renderUrl)
        assertEquals(renderUrl, registry.lookupTarget("q1")?.source?.url)

        // Advance clock past 5-minute DEFAULT_TTL_MS so cached source expires.
        nowMs += 6 * 60_000L
        assertNull(registry.lookupTarget("q1")?.source)

        // Source refresh supplies Vercel for the same row/generation; nonzero seek MUST still select pinned Render.
        registry.setResolvedSources(
            1L,
            listOf(ResolvedSourceInput("q1", key, TrackSource(vercelUrl))),
        )
        val refreshedUrl = registry.lookupTarget("q1")?.source?.url
        assertEquals(vercelUrl, refreshedUrl)
        assertEquals(
            renderUrl,
            tracker.effectivePreResolvedUrl("q1", 1L, "jiosaavn", position = 4096L, registrySourceUrl = refreshedUrl),
        )
        assertEquals(
            listOf(renderUrl),
            tracker.candidateUrlsForOpen(
                queueId = "q1",
                generation = 1L,
                trackId = "jiosaavn:abc_123",
                position = 4096L,
                primaryOrigin = "https://m14u-jiosaavn.vercel.app",
                fallbackOrigin = "https://m14u-jiosaavn.onrender.com",
            ),
        )
    }

    @Test
    fun sessionTrackerRequiresMatchingStrongETagOnNonzeroReopen() {
        val registry = PlaybackSourceRegistry(maxRetriesPerLoad = 1)
        val tracker = PlaybackService.JioSaavnSessionTracker(registry)
        val renderUrl = "https://m14u-jiosaavn.onrender.com/api/audio/abc_123"

        assertEquals(
            "\"0x8DF3B1756AC353A\"",
            PlaybackService.extractStrongETag(mapOf("ETag" to listOf("  \"0x8DF3B1756AC353A\"  "))),
        )
        assertEquals("\"\"", PlaybackService.extractStrongETag(mapOf("etag" to listOf("\"\""))))
        assertNull(PlaybackService.extractStrongETag(mapOf("etag" to listOf("W/\"weak\""))))
        assertNull(PlaybackService.extractStrongETag(mapOf("etag" to listOf("\"a\", \"b\""))))
        assertNull(PlaybackService.extractStrongETag(mapOf("etag" to listOf("\"has space\""))))
        assertNull(PlaybackService.extractStrongETag(mapOf("etag" to listOf("\"has\ttab\""))))
        assertNull(PlaybackService.extractStrongETag(mapOf("etag" to listOf("\"a\"", "\"b\""))))
        assertNull(PlaybackService.extractStrongETag(emptyMap()))

        // Unpinned nonzero reopen fails closed.
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("\"0xAAA\""))))

        // Missing or weak initial ETag fails closed on nonzero reopen.
        tracker.pinUrl("q1", 1L, renderUrl, emptyMap())
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("\"0xAAA\""))))
        tracker.pinUrl("q1", 1L, renderUrl, mapOf("ETag" to listOf("W/\"0xAAA\"")))
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("\"0xAAA\""))))

        // Pin Render stream with a strong ETag captured at position 0.
        tracker.pinUrl("q1", 1L, renderUrl, mapOf("etag" to listOf("\"0xAAA\"")))

        // Matching strong ETag at nonzero offset succeeds.
        assertTrue(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("\"0xAAA\""))))

        // Different, weak, combined, or missing ETag at nonzero offset is rejected before reading bytes.
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("\"0xBBB\""))))
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("W/\"0xAAA\""))))
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, mapOf("ETag" to listOf("\"0xAAA\", \"0xBBB\""))))
        assertFalse(tracker.verifyReopenIdentity("q1", 1L, 4096L, emptyMap()))

        // Position 0 is allowed to start a new session even with a new ETag.
        assertTrue(tracker.verifyReopenIdentity("q1", 1L, 0L, mapOf("ETag" to listOf("\"0xBBB\""))))
    }
}
