package br.com.koma.print.core

import java.net.SocketTimeoutException
import java.util.concurrent.atomic.AtomicReference

/**
 * Bounds the pre-write, blocking Android RFCOMM connect. The timer can only
 * close its own socket before the connection is handed to the writer.
 */
fun connectSppWithDeadline(
    scheduleAbort: (() -> Unit) -> AutoCloseable,
    abortConnect: () -> Unit,
    connect: () -> Unit,
) {
    val state = AtomicReference(ConnectState.CONNECTING)
    val timer = scheduleAbort {
        if (state.compareAndSet(ConnectState.CONNECTING, ConnectState.EXPIRED)) {
            runCatching { abortConnect() }
        }
    }
    try {
        try {
            connect()
        } catch (e: Exception) {
            if (!state.compareAndSet(ConnectState.CONNECTING, ConnectState.FINISHED) && e !is InterruptedException) {
                throw SocketTimeoutException("Tempo limite para conectar à impressora Bluetooth.").apply {
                    initCause(e)
                }
            }
            throw e
        }
        if (!state.compareAndSet(ConnectState.CONNECTING, ConnectState.FINISHED)) {
            throw SocketTimeoutException("Tempo limite para conectar à impressora Bluetooth.")
        }
    } finally {
        state.compareAndSet(ConnectState.CONNECTING, ConnectState.FINISHED)
        timer.close()
    }
}

private enum class ConnectState { CONNECTING, FINISHED, EXPIRED }
