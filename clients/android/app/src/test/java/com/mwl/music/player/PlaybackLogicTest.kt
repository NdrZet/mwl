package com.mwl.music.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackLogicTest {
    @Test
    fun nextRepeatModeCyclesOffAllOneOff() {
        assertEquals(RepeatMode.ALL, PlaybackLogic.nextRepeatMode(RepeatMode.OFF))
        assertEquals(RepeatMode.ONE, PlaybackLogic.nextRepeatMode(RepeatMode.ALL))
        assertEquals(RepeatMode.OFF, PlaybackLogic.nextRepeatMode(RepeatMode.ONE))
    }

    @Test
    fun minReportSecondsRespectsCapAndFloor() {
        assertEquals(10.0, PlaybackLogic.minReportSeconds(240.0), 0.001)
        assertEquals(10.0, PlaybackLogic.minReportSeconds(20.0), 0.001)
        assertEquals(7.0, PlaybackLogic.minReportSeconds(14.0), 0.001)
        assertEquals(3.0, PlaybackLogic.minReportSeconds(4.0), 0.001)
        assertEquals(3.0, PlaybackLogic.minReportSeconds(1.0), 0.001)
        assertEquals(10.0, PlaybackLogic.minReportSeconds(0.0), 0.001)
        assertEquals(10.0, PlaybackLogic.minReportSeconds(Double.NaN), 0.001)
        assertEquals(10.0, PlaybackLogic.minReportSeconds(-5.0), 0.001)
    }

    @Test
    fun shouldReportPlayFiltersExternalAndShortListens() {
        assertFalse(PlaybackLogic.shouldReportPlay(isExternal = true, listenedSec = 60.0, durationSec = 180.0))
        assertFalse(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 9.9, durationSec = 180.0))
        assertTrue(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 10.0, durationSec = 180.0))
        assertFalse(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 6.9, durationSec = 14.0))
        assertTrue(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 7.0, durationSec = 14.0))
        assertFalse(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 2.5, durationSec = 4.0))
        assertTrue(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 3.0, durationSec = 4.0))
        assertFalse(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = Double.NaN, durationSec = 100.0))
        assertFalse(PlaybackLogic.shouldReportPlay(isExternal = false, listenedSec = 0.0, durationSec = 100.0))
    }

    @Test
    fun completionAndSkipClassification() {
        assertTrue(PlaybackLogic.isCompletedPlay(listenedSec = 20.0, durationSec = 200.0, endedNaturally = true))
        assertTrue(PlaybackLogic.isCompletedPlay(listenedSec = 170.0, durationSec = 200.0, endedNaturally = false))
        assertFalse(PlaybackLogic.isCompletedPlay(listenedSec = 169.0, durationSec = 200.0, endedNaturally = false))

        assertFalse(PlaybackLogic.isSkippedPlay(listenedSec = 20.0, durationSec = 200.0, endedNaturally = true))
        assertTrue(PlaybackLogic.isSkippedPlay(listenedSec = 25.0, durationSec = 200.0, endedNaturally = false))
        assertFalse(PlaybackLogic.isSkippedPlay(listenedSec = 35.0, durationSec = 200.0, endedNaturally = false))
        assertTrue(PlaybackLogic.isSkippedPlay(listenedSec = 9.0, durationSec = 20.0, endedNaturally = false))
        assertFalse(PlaybackLogic.isSkippedPlay(listenedSec = 10.0, durationSec = 20.0, endedNaturally = false))
    }

    @Test
    fun moveItemAdjustsCurrentIndexAcrossAllDirections() {
        val items = listOf("a", "b", "c", "d")

        val moveCurrent = PlaybackLogic.moveItem(items, currentIndex = 1, fromIndex = 1, toIndex = 3)
        assertEquals(listOf("a", "c", "d", "b"), moveCurrent.items)
        assertEquals(3, moveCurrent.currentIndex)

        val moveBeforeToAfter = PlaybackLogic.moveItem(items, currentIndex = 2, fromIndex = 0, toIndex = 2)
        assertEquals(listOf("b", "c", "a", "d"), moveBeforeToAfter.items)
        assertEquals(1, moveBeforeToAfter.currentIndex)

        val moveAfterToBefore = PlaybackLogic.moveItem(items, currentIndex = 1, fromIndex = 3, toIndex = 0)
        assertEquals(listOf("d", "a", "b", "c"), moveAfterToBefore.items)
        assertEquals(2, moveAfterToBefore.currentIndex)

        val moveUnrelated = PlaybackLogic.moveItem(items, currentIndex = 0, fromIndex = 2, toIndex = 3)
        assertEquals(listOf("a", "b", "d", "c"), moveUnrelated.items)
        assertEquals(0, moveUnrelated.currentIndex)

        val outOfBounds = PlaybackLogic.moveItem(items, currentIndex = 1, fromIndex = -1, toIndex = 2)
        assertEquals(items, outOfBounds.items)
        assertEquals(1, outOfBounds.currentIndex)
    }

    @Test
    fun removeAtAndAdjustIndexHandlesHeadCurrentTailAndSingle() {
        val single = PlaybackLogic.removeAtAndAdjustIndex(listOf("a"), currentIndex = 0, removeIndex = 0)
        assertEquals(emptyList<String>(), single.items)
        assertEquals(-1, single.currentIndex)

        val items = listOf("a", "b", "c")
        val removeBefore = PlaybackLogic.removeAtAndAdjustIndex(items, currentIndex = 2, removeIndex = 0)
        assertEquals(listOf("b", "c"), removeBefore.items)
        assertEquals(1, removeBefore.currentIndex)

        val removeCurrentMiddle = PlaybackLogic.removeAtAndAdjustIndex(items, currentIndex = 1, removeIndex = 1)
        assertEquals(listOf("a", "c"), removeCurrentMiddle.items)
        assertEquals(1, removeCurrentMiddle.currentIndex)

        val removeCurrentLast = PlaybackLogic.removeAtAndAdjustIndex(items, currentIndex = 2, removeIndex = 2)
        assertEquals(listOf("a", "b"), removeCurrentLast.items)
        assertEquals(1, removeCurrentLast.currentIndex)

        val removeAfter = PlaybackLogic.removeAtAndAdjustIndex(items, currentIndex = 0, removeIndex = 2)
        assertEquals(listOf("a", "b"), removeAfter.items)
        assertEquals(0, removeAfter.currentIndex)

        val invalid = PlaybackLogic.removeAtAndAdjustIndex(items, currentIndex = 1, removeIndex = 5)
        assertEquals(items, invalid.items)
        assertEquals(1, invalid.currentIndex)
    }

    @Test
    fun insertNextIndexPlacesItemAfterCurrentOrAtSafeBound() {
        assertEquals(0, PlaybackLogic.insertNextIndex(queueSize = 0, currentIndex = -1))
        assertEquals(1, PlaybackLogic.insertNextIndex(queueSize = 3, currentIndex = 0))
        assertEquals(3, PlaybackLogic.insertNextIndex(queueSize = 3, currentIndex = 2))
        assertEquals(3, PlaybackLogic.insertNextIndex(queueSize = 3, currentIndex = -1))
    }

    @Test
    fun sleepTimerTransitionsForTimedAndEndOfTrackModes() {
        val off = PlaybackLogic.initialSleepTimer(SleepTimerMode.OFF)
        assertEquals(SleepTimerMode.OFF, off.mode)
        assertNull(off.remainingMs)
        assertFalse(PlaybackLogic.tickSleepTimer(off, 1_000L).shouldPause)

        val timed = PlaybackLogic.initialSleepTimer(SleepTimerMode.MIN_15)
        assertEquals(SleepTimerMode.MIN_15, timed.mode)
        assertEquals(900_000L, timed.remainingMs)

        val afterOneSec = PlaybackLogic.tickSleepTimer(timed, 1_000L)
        assertFalse(afterOneSec.shouldPause)
        assertEquals(SleepTimerMode.MIN_15, afterOneSec.state.mode)
        assertEquals(899_000L, afterOneSec.state.remainingMs)

        val expired = PlaybackLogic.tickSleepTimer(afterOneSec.state, 900_000L)
        assertTrue(expired.shouldPause)
        assertEquals(SleepTimerMode.OFF, expired.state.mode)
        assertNull(expired.state.remainingMs)

        val endOfTrack = PlaybackLogic.initialSleepTimer(SleepTimerMode.END_OF_TRACK)
        assertEquals(SleepTimerMode.END_OF_TRACK, endOfTrack.mode)
        assertNull(endOfTrack.remainingMs)
        assertFalse(PlaybackLogic.tickSleepTimer(endOfTrack, 60_000L).shouldPause)
        assertFalse(PlaybackLogic.onTrackEndedForSleepTimer(endOfTrack, isTrackBoundary = false).shouldPause)

        val triggered = PlaybackLogic.onTrackEndedForSleepTimer(endOfTrack, isTrackBoundary = true)
        assertTrue(triggered.shouldPause)
        assertEquals(SleepTimerMode.OFF, triggered.state.mode)
        assertNull(triggered.state.remainingMs)
    }
}
