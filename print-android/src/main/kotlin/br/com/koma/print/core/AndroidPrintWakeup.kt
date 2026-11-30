package br.com.koma.print.core

import java.io.Closeable
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Process only complete, bounded SSE records from KÔMA. Hints never replace a claim. */
fun readPrintWakeupEvents(body: InputStream, accept: (String, String) -> Unit) {
    val reader = body.bufferedReader(Charsets.UTF_8)
    var name = ""
    var data = ""
    var line = StringBuilder()
    while (true) {
        val next = reader.read()
        if (next < 0) return
        if (next == 13) continue
        if (next != 10) {
            if (line.length >= 2_048) error("Invalid print wakeup record")
            line.append(next.toChar())
            continue
        }
        val value = line.toString()
        line = StringBuilder()
        when {
            value.isEmpty() -> {
                if (name.isNotEmpty() && data.isNotEmpty()) accept(name, data)
                name = ""
                data = ""
            }
            value.startsWith("event:") -> name = value.substringAfter(':').trim()
            value.startsWith("data:") -> {
                if (data.isNotEmpty()) error("Unexpected print wakeup frame")
                data = value.substringAfter(':').trim()
            }
        }
    }
}

/** Single bounded notification bit; multiple changes are coalesced before an atomic claim. */
class AndroidPrintWakeSignal {
    private val lock = ReentrantLock()
    private val changed = lock.newCondition()
    private var pending = false
    private var closed = false
    @Volatile var available = false
        private set

    fun receive(event: String, data: String) {
        lock.withLock {
            if (closed) return
            when (event) {
                "transport", "ready" -> {
                    val before = available
                    available = Regex(""""push_available"\s*:\s*true(?=\s*[,}])""").containsMatchIn(data)
                    if (event == "ready" || before != available) signal()
                }
                "print-job" -> signal()
            }
        }
    }

    private fun signal() {
        pending = true
        changed.signalAll()
    }

    fun disconnected() = lock.withLock {
        if (available) {
            available = false
            signal()
        }
    }

    fun await(millis: Long): Boolean = lock.withLock {
        if (!pending && !closed) changed.await(millis.coerceAtLeast(1), TimeUnit.MILLISECONDS)
        pending.also { pending = false }
    }

    fun close() = lock.withLock {
        closed = true
        available = false
        changed.signalAll()
    }
}

/** Same tenant-scoped stream as desktop. Connection failures retain normal idle polling. */
class AndroidPrintWakeup(baseUrl: String, private val token: String) : Closeable {
    val signal = AndroidPrintWakeSignal()
    private val stopped = CountDownLatch(1)
    private val url = URI.create(baseUrl.trimEnd('/') + "/api/print-agents/events").toURL()
    @Volatile private var socket: HttpURLConnection? = null
    private val runner = Thread({ run() }, "koma-print-android-wakeup").apply {
        isDaemon = true
        start()
    }

    private fun run() {
        var delay = 4_000L
        while (stopped.count != 0L) {
            var serverDelay = 0L
            var current: HttpURLConnection? = null
            try {
                current = url.openConnection() as HttpURLConnection
                socket = current
                if (stopped.count == 0L) return
                current.instanceFollowRedirects = false
                current.connectTimeout = 5_000
                current.readTimeout = 35_000
                current.setRequestProperty("Accept", "text/event-stream")
                current.setRequestProperty("Cache-Control", "no-cache")
                current.setRequestProperty("X-Agent-Token", token)
                val status = current.responseCode
                if (status == 401 || status == 403) {
                    signal.disconnected()
                    return // The normal authenticated HTTP lane decides whether binding is revoked.
                }
                serverDelay = if (status == 404 || status == 405) 60_000 else
                    (current.getHeaderField("Retry-After")?.toLongOrNull()?.coerceIn(0, 120) ?: 0) * 1_000
                if (status == 200 && current.contentType?.startsWith("text/event-stream") == true) {
                    current.inputStream.use { stream ->
                        readPrintWakeupEvents(stream) { event, data ->
                            if (stopped.count == 0L) return@readPrintWakeupEvents
                            if (event == "ready" || event == "transport") delay = 4_000L
                            signal.receive(event, data)
                        }
                    }
                }
            } catch (_: Exception) {
                // Network failure must not suspend printing; no token or payload is logged.
            } finally {
                signal.disconnected()
                current?.disconnect()
                socket = null
            }
            if (stopped.await(maxOf(serverDelay, delay + Random.nextLong(0, 1_000)), TimeUnit.MILLISECONDS)) return
            delay = (delay * 2).coerceAtMost(30_000)
        }
    }

    override fun close() {
        stopped.countDown()
        signal.close()
        // Do not interrupt the caller or block on socket shutdown. The timeout bounds this thread.
        val active = socket
        if (active != null) Thread({ runCatching { active.disconnect() } }, "koma-print-android-close").apply {
            isDaemon = true
            start()
        }
    }
}

fun androidPrintClaimIntervalMs(
    idleIntervalMs: Long,
    pushAvailable: Boolean,
    hasActivity: Boolean,
    printerDispatchable: Boolean = true,
): Long = if (pushAvailable && !hasActivity && printerDispatchable) 60_000L else idleIntervalMs
