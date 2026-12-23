package br.com.koma.print.core

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.SocketTimeoutException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import kotlin.test.assertTrue

class SppConnectDeadlineTest {
    private class Timer {
        lateinit var expire: () -> Unit
        var cancelled = false
        fun schedule(task: () -> Unit): AutoCloseable {
            expire = task
            return AutoCloseable { cancelled = true }
        }
    }

    @Test fun staleTimerCannotCloseAConnectedSocket() {
        val timer = Timer()
        var closes = 0
        connectSppWithDeadline(timer::schedule, { closes++ }) {}
        timer.expire() // Simulate the scheduler arriving as the socket is handed off.
        assertTrue(timer.cancelled)
        assertEquals(0, closes)
    }

    @Test fun expiredConnectClosesOnlyItsSocketAndDoesNotReachTheWriter() {
        val timer = Timer()
        var closes = 0
        val error = IOException("connect aborted by close")
        val ex = assertFailsWith<SocketTimeoutException> {
            connectSppWithDeadline(timer::schedule, { closes++ }) {
                timer.expire()
                throw error
            }
        }
        timer.expire()
        assertSame(error, ex.cause)
        assertEquals(1, closes)
        assertTrue(timer.cancelled)
    }

    @Test fun aTimeoutAcrossAllStrategiesNeverMarksTheReceiptAsPossiblyWritten() {
        val policy = BluetoothReconnectPolicy()
        var calls = 0
        var writes = 0
        val result = policy.transmit(
            byteArrayOf(42),
            openOutput = {
                calls++
                val timer = Timer()
                connectSppWithDeadline(timer::schedule, {}) {
                    // Even if the vendor returns success after the deadline, don't write.
                    timer.expire()
                }
                ByteArrayOutputStream()
            },
            close = {},
            onWriteStarting = { writes++ },
            sleeper = {},
        )
        assertEquals(3, calls)
        assertEquals(0, writes)
        assertEquals("bluetooth_unavailable", result.errorCode)
        assertTrue(result.definitelyNotSent)
    }

    @Test fun aFastFailureIsNotReportedAsADeadlineAndTheFallbackCanWriteOnce() {
        val out = ByteArrayOutputStream()
        var writes = 0
        val result = BluetoothReconnectPolicy().transmit(
            byteArrayOf(42),
            openOutput = { strategy ->
                val timer = Timer()
                connectSppWithDeadline(timer::schedule, {}) {
                    if (strategy == SppSocketStrategy.SECURE_SPP_UUID) throw IOException("refused")
                }
                out
            },
            close = {},
            onWriteStarting = { writes++ },
            sleeper = {},
        )
        assertTrue(result.success)
        assertEquals(2, result.attempts)
        assertEquals(1, writes)
        assertEquals(listOf(42.toByte()), out.toByteArray().toList())
    }
}
