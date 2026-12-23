package br.com.koma.print.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AndroidPrintWakeupTest {
    @Test
    fun `healthy idle stream coalesces wakes and failed stream resumes usual cadence`() {
        val signal = AndroidPrintWakeSignal()
        val live = """{"push_available":true}"""
        signal.receive("transport", live)
        signal.receive("ready", live)
        assertTrue(signal.available)
        assertTrue(signal.await(1))
        assertFalse(signal.await(1))
        repeat(3) { signal.receive("transport", live) }
        assertFalse(signal.await(1))
        repeat(100) { signal.receive("print-job", """{"reason":"queue-changed"}""") }
        assertTrue(signal.await(1))
        assertFalse(signal.await(1))
        assertEquals(60_000L, androidPrintClaimIntervalMs(12_000, signal.available, false))
        assertEquals(12_000L, androidPrintClaimIntervalMs(12_000, signal.available, false, printerDispatchable = false))
        assertEquals(450L, androidPrintClaimIntervalMs(450, signal.available, true))
        signal.disconnected()
        assertTrue(signal.await(1))
        assertFalse(signal.available)
        assertEquals(12_000L, androidPrintClaimIntervalMs(12_000, signal.available, false))
        assertEquals(5.0, 60_000.0 / 12_000.0) // 5 idle claims/min before, 1/min healthy now.
        signal.close()
        signal.receive("ready", live)
        assertFalse(signal.available)
    }

    @Test
    fun `SSE parser ignores partial records and rejects oversized lines`() {
        val seen = mutableListOf<Pair<String, String>>()
        val wire = ": keepalive\r\nevent:ready\r\ndata:{\"push_available\":true}\r\n\r\n" +
            "event:print-job\ndata:{}\n\nevent:transport\ndata:{\"push_available\":false}"
        readPrintWakeupEvents(wire.byteInputStream()) { name, data -> seen.add(name to data) }
        assertEquals(listOf("ready" to """{"push_available":true}""", "print-job" to "{}"), seen)
        assertFailsWith<IllegalStateException> {
            readPrintWakeupEvents(("data:" + "x".repeat(3000)).byteInputStream()) { _, _ -> error("never") }
        }
    }
}
