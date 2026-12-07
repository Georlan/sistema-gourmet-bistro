package br.com.koma.print.app

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothClass
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import br.com.koma.print.core.BluetoothPrinterDevice
import br.com.koma.print.core.BluetoothReconnectPolicy
import br.com.koma.print.core.BluetoothSppTransport
import br.com.koma.print.core.BluetoothTransmissionGate
import br.com.koma.print.core.OemCompatibilityPolicy
import br.com.koma.print.core.PrinterPaperProfile
import br.com.koma.print.core.SppSocketStrategy
import br.com.koma.print.core.SppConnectionEvidence
import br.com.koma.print.core.SppTransmissionResult
import br.com.koma.print.core.connectSppWithDeadline
import java.io.Closeable
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Implementação Android real de `BluetoothSppTransport` para impressoras térmicas
 * 58 mm Bluetooth Classic SPP (como a Kapbom KA-1445).
 *
 * Trata diferenças entre marcas de celulares Android (Samsung, Xiaomi, Motorola, Realme):
 * - Cancela discovery ativo antes do `socket.connect()`.
 * - Tenta `createRfcommSocketToServiceRecord(SPP_UUID)` seguro, depois inseguro
 *   (`createInsecureRfcommSocketToServiceRecord`), e por último canal RFCOMM 1 direto
 *   via reflexão (necessário em controladoras térmicas chinesas KA-1445 / MPT-II em alguns chipsets MediaTek/Qualcomm).
 * - Envia os bytes fatiados em blocos de 256 bytes com `flush()` para evitar estouro do buffer serial de 58 mm.
 */
class AndroidBluetoothSppAdapter(
    private val context: Context,
    private val reconnectPolicy: BluetoothReconnectPolicy = BluetoothReconnectPolicy(),
) : BluetoothSppTransport {

    private fun bluetoothAdapter(): BluetoothAdapter? {
        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return manager?.adapter
    }

    fun hasBluetoothPermission(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return context.checkSelfPermission(OemCompatibilityPolicy.PERMISSION_BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        }
        return true
    }

    @SuppressLint("MissingPermission")
    fun isBluetoothEnabled(): Boolean =
        hasBluetoothPermission() && runCatching { bluetoothAdapter()?.isEnabled == true }.getOrDefault(false)

    fun isSocketConnected(address: String): Boolean = socketEvidence.isConnected(address)

    fun observeSocketChanges(listener: () -> Unit): Closeable = socketEvidence.observe(listener)

    @SuppressLint("MissingPermission")
    override fun listPairedSppPrinters(): List<BluetoothPrinterDevice> {
        val adapter = bluetoothAdapter() ?: return emptyList()
        if (!hasBluetoothPermission()) return emptyList()
        val btEnabled = runCatching { adapter.isEnabled }.getOrDefault(false)

        val bonded = runCatching { adapter.bondedDevices.orEmpty() }.getOrDefault(emptySet())
            .filter(::isBonded)
        val mapped = bonded
            .filter { isLikelyThermalPrinter(it) }
            .map { device ->
                val name = runCatching { device.name }.getOrNull()?.takeIf { it.isNotBlank() }
                    ?: "Bluetooth ${device.address}"
                val profile = PrinterPaperProfile.infer(name)
                BluetoothPrinterDevice(
                    name = name,
                    address = device.address,
                    paired = true,
                    connected = btEnabled && isSocketConnected(device.address),
                    sppSupported = true,
                    configured = true,
                    isDefault = false,
                    bluetoothEnabled = btEnabled,
                    permissionGranted = true,
                    profile = profile,
                    eligibleForAutomaticSelection = isRecognizedThermalPrinter(device),
                )
            }
            .sortedWith(
                compareByDescending<BluetoothPrinterDevice> { it.profile.paperWidthMm <= 58 }
                    .thenBy { it.name.lowercase() },
            )

        val result = if (mapped.isNotEmpty()) {
            mapped.mapIndexed { idx, p -> p.copy(isDefault = idx == 0) }
        } else {
            bonded.mapIndexed { idx, device ->
                val name = runCatching { device.name }.getOrNull()?.takeIf { it.isNotBlank() }
                    ?: "Bluetooth ${device.address}"
                BluetoothPrinterDevice(
                    name = name,
                    address = device.address,
                    paired = true,
                    connected = btEnabled && isSocketConnected(device.address),
                    sppSupported = true,
                    configured = true,
                    isDefault = idx == 0,
                    bluetoothEnabled = btEnabled,
                    permissionGranted = true,
                    profile = PrinterPaperProfile.infer(name),
                    eligibleForAutomaticSelection = false,
                )
            }
        }
        Log.i(TAG, "listPairedSppPrinters: ${result.size} impressora(s): ${result.map { "${it.name} (${it.address})" }}")
        return result
    }

    @SuppressLint("MissingPermission")
    override fun sendRawPayload(
        device: BluetoothPrinterDevice,
        payload: ByteArray,
        onWriteStarting: () -> Unit,
    ): SppTransmissionResult = sharedTransmissionGate.send {
        transmitRawPayload(device, payload, onWriteStarting)
    }

    @SuppressLint("MissingPermission")
    private fun transmitRawPayload(
        device: BluetoothPrinterDevice,
        payload: ByteArray,
        onWriteStarting: () -> Unit,
    ): SppTransmissionResult {
        if (!hasBluetoothPermission()) {
            return SppTransmissionResult(
                success = false,
                definitelyNotSent = true,
                attempts = 0,
                errorCode = "bluetooth_permission_missing",
                errorMessage = "Permissão BLUETOOTH_CONNECT não concedida no Android.",
            )
        }
        val adapter = bluetoothAdapter()
            ?: return SppTransmissionResult(
                success = false,
                definitelyNotSent = true,
                attempts = 0,
                errorCode = "bluetooth_not_supported",
                errorMessage = "Adaptador Bluetooth indisponível neste aparelho.",
            )
        if (!adapter.isEnabled) {
            return SppTransmissionResult(
                success = false,
                definitelyNotSent = true,
                attempts = 0,
                errorCode = "bluetooth_disabled",
                errorMessage = "Bluetooth desligado no celular.",
            )
        }

        val remoteDevice = runCatching {
            adapter.getRemoteDevice(device.normalizedAddress)
        }.getOrElse { err ->
            return SppTransmissionResult(
                success = false,
                definitelyNotSent = true,
                attempts = 0,
                errorCode = "invalid_bluetooth_address",
                errorMessage = "Endereço MAC Bluetooth inválido (${device.normalizedAddress}): ${err.message}",
            )
        }

        if (!isBonded(remoteDevice)) {
            return SppTransmissionResult(
                success = false,
                definitelyNotSent = true,
                attempts = 0,
                errorCode = "bluetooth_not_bonded",
                errorMessage = "A impressora não está mais pareada. Pareie novamente no Android.",
            )
        }

        var socket: BluetoothSocket? = null
        var liveObservation: Closeable? = null
        return reconnectPolicy.transmit(
            payload = payload,
            openOutput = { strategy ->
                if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
                    runCatching { if (adapter.isDiscovering) adapter.cancelDiscovery() }
                }
                check(isBonded(remoteDevice)) { "A impressora perdeu o pareamento." }
                val opened = openSocket(remoteDevice, strategy).also { socket = it }
                // Android documents that closing the socket aborts a blocking connect.
                connectSppWithDeadline(
                    scheduleAbort = { abort ->
                        val future = connectDeadlines.schedule({ abort() }, SPP_CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                        AutoCloseable { future.cancel(false) }
                    },
                    abortConnect = opened::close,
                    connect = opened::connect,
                )
                val output = opened.outputStream
                liveObservation = socketEvidence.opened(device.normalizedAddress) { opened.isConnected }
                output
            },
            close = {
                liveObservation?.close()
                liveObservation = null
                val previous = socket
                socket = null
                previous?.close()
            },
            onWriteStarting = onWriteStarting,
        )
    }

    @SuppressLint("MissingPermission")
    private fun isBonded(device: BluetoothDevice): Boolean =
        runCatching { device.bondState == BluetoothDevice.BOND_BONDED }.getOrDefault(false)

    @SuppressLint("MissingPermission")
    private fun openSocket(
        remoteDevice: BluetoothDevice,
        strategy: SppSocketStrategy,
    ): BluetoothSocket = when (strategy) {
        SppSocketStrategy.SECURE_SPP_UUID ->
            remoteDevice.createRfcommSocketToServiceRecord(BluetoothPrinterDevice.SPP_UUID)
        SppSocketStrategy.INSECURE_SPP_UUID ->
            remoteDevice.createInsecureRfcommSocketToServiceRecord(BluetoothPrinterDevice.SPP_UUID)
        SppSocketStrategy.RFCOMM_CHANNEL_1_FALLBACK -> {
            val method = remoteDevice.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
            method.invoke(remoteDevice, 1) as BluetoothSocket
        }
    }

    @SuppressLint("MissingPermission")
    private fun isLikelyThermalPrinter(device: BluetoothDevice): Boolean {
        if (isRecognizedThermalPrinter(device)) return true
        // Preserve legacy candidates for explicit selection; a generic name
        // is not evidence that the device is safe to select automatically.
        if (runCatching { "bluetooth" in device.name.orEmpty().lowercase() }.getOrDefault(false)) return true
        val majorClass = runCatching { device.bluetoothClass?.majorDeviceClass }.getOrNull()
        return majorClass == BluetoothClass.Device.Major.UNCATEGORIZED
    }

    @SuppressLint("MissingPermission")
    private fun isRecognizedThermalPrinter(device: BluetoothDevice): Boolean {
        val name = runCatching { device.name.orEmpty() }.getOrDefault("")
        val inferred = PrinterPaperProfile.infer(name)
        if (inferred.paperWidthMm <= 58) return true
        val lower = name.lowercase()
        if (
            "printer" in lower ||
            "pos" in lower ||
            "mtp" in lower ||
            "mpt" in lower ||
            "kapbom" in lower ||
            "ka-1445" in lower ||
            "ka1445" in lower ||
            "58" in lower
        ) {
            return true
        }
        val majorClass = runCatching { device.bluetoothClass?.majorDeviceClass }.getOrNull()
        return majorClass == BluetoothClass.Device.Major.IMAGING
    }

    companion object {
        private const val SPP_CONNECT_TIMEOUT_MS = 7_000L
        private val connectDeadlines = ScheduledThreadPoolExecutor(1) { task ->
            Thread(task, "koma-print-spp-deadline").apply { isDaemon = true }
        }.apply { removeOnCancelPolicy = true }
        private const val TAG = "KomaPrintBT"
        // O serviço automático e o botão de teste criam adaptadores diferentes.
        // Compartilham uma única porta de transmissão por processo Android.
        private val sharedTransmissionGate = BluetoothTransmissionGate()
        private val socketEvidence = SppConnectionEvidence()
    }
}
