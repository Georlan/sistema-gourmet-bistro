package br.com.koma.print.core

import java.io.Closeable
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.atomic.AtomicReference

/**
 * Tracks this process's real RFCOMM socket, not the Android adapter or bond.
 * Each write owns a short-lived observation; a delayed close cannot clear a
 * different observation. This is not evidence that bytes or paper arrived.
 */
class SppConnectionEvidence {
    private class Observation(val address: String, val socketIsOpen: () -> Boolean)

    private val current = AtomicReference<Observation?>()
    private val observers = CopyOnWriteArraySet<() -> Unit>()

    fun opened(address: String, socketIsOpen: () -> Boolean): Closeable {
        val observation = Observation(BluetoothPrinterDevice.normalizeMacAddress(address), socketIsOpen)
        current.set(observation)
        notifyChanged()
        return Closeable {
            if (current.compareAndSet(observation, null)) notifyChanged()
        }
    }

    fun isConnected(address: String): Boolean = current.get()?.let {
        it.address == BluetoothPrinterDevice.normalizeMacAddress(address) &&
            runCatching(it.socketIsOpen).getOrDefault(false)
    } == true

    fun observe(listener: () -> Unit): Closeable {
        observers.add(listener)
        return Closeable { observers.remove(listener) }
    }

    private fun notifyChanged() {
        observers.forEach { runCatching(it) }
    }
}
