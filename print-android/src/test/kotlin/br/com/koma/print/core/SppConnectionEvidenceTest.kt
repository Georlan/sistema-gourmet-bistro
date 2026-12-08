package br.com.koma.print.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SppConnectionEvidenceTest {
    @Test
    fun liveSocketIsScopedToItsPrinterAndExpiresOnClose() {
        val evidence = SppConnectionEvidence()
        val target = "AA:01:23:45:67:89"
        val another = "01:02:03:04:05:06"
        var open = true
        assertFalse(evidence.isConnected(target))

        val samples = mutableListOf<Boolean>()
        val subscription = evidence.observe { samples.add(evidence.isConnected(target)) }
        val observation = evidence.opened("aa-01-23-45-67-89") { open }
        assertTrue(evidence.isConnected(target))
        assertFalse(evidence.isConnected(another))

        open = false
        assertFalse(evidence.isConnected(target))
        observation.close()
        assertEquals(listOf(true, false), samples)
        subscription.close()
        evidence.opened(target) { true }.close()
        assertEquals(2, samples.size)
    }

    @Test
    fun finishingOldObservationCannotClearNewSocket() {
        val evidence = SppConnectionEvidence()
        val target = "AA:01:23:45:67:89"
        val old = evidence.opened(target) { true }
        val replacement = evidence.opened(target) { true }
        old.close()
        assertTrue(evidence.isConnected(target))
        replacement.close()
        assertFalse(evidence.isConnected(target))
    }
}
