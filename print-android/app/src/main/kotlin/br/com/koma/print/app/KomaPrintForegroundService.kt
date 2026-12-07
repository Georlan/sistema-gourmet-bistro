package br.com.koma.print.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import br.com.koma.print.core.AgentRevokedException
import br.com.koma.print.core.AndroidPrintWorker
import br.com.koma.print.core.AndroidPrintWakeup
import br.com.koma.print.core.BluetoothPrinterDevice
import br.com.koma.print.core.BluetoothSppTransport
import br.com.koma.print.core.SppTransmissionResult
import br.com.koma.print.core.androidPrintClaimIntervalMs
import br.com.koma.print.core.FilePrintJournal
import br.com.koma.print.core.JdkPrintAgentHttpTransport
import br.com.koma.print.core.KomaPrintAgentClient
import br.com.koma.print.core.nextIdlePollIntervalMs
import br.com.koma.print.core.bluetoothReconnectDelayMs
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.min

/**
 * Serviço em primeiro plano (`ForegroundService`) para manter a impressão Bluetooth SPP
 * ativa com a tela bloqueada em Android 8.0+ (API 26+).
 *
 * - Usa `PARTIAL_WAKE_LOCK` com timeout estrito durante o ciclo de polling/envio RFCOMM
 *   para evitar suspensão da CPU no meio de um cupom 58 mm.
 * - Respeita a regra de frugalidade do KÔMA: heartbeat espaçado a cada 30s e backoff
 *   econômico quando não há pedidos na fila.
 */
class KomaPrintForegroundService : Service() {
    private val running = AtomicBoolean(false)
    @Volatile
    private var workerThread: Thread? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action.orEmpty()
        val store = AgentPreferencesStore(this)
        Log.i(TAG, "onStartCommand: action=$action")
        if (action == ACTION_STOP) {
            store.setAutoStartEnabled(false)
            store.updateLastStatus("Serviço de impressão automática pausado pelo operador.")
            stopForegroundLoop()
            stopSelf()
            return START_NOT_STICKY
        }

        val config = store.load()
        if (!config.isConfigured || (intent == null && !config.autoStartEnabled)) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        try {
            promoteToForeground("Iniciando KÔMA Print…")
        } catch (err: RuntimeException) {
            store.setAutoStartEnabled(false)
            store.updateLastStatus("Permissão do Android não permite ativar impressão. Abra o app.")
            Log.w(TAG, "Não foi possível iniciar serviço Bluetooth: " + err.javaClass.simpleName)
            stopSelf(startId)
            return START_NOT_STICKY
        }
        store.setAutoStartEnabled(true)
        startForegroundLoopIfNeeded()
        Log.i(TAG, "Serviço KomaPrintForegroundService iniciado.")
        return START_STICKY
    }

    override fun onDestroy() {
        stopForegroundLoop()
        super.onDestroy()
    }

    private fun startForegroundLoopIfNeeded() {
        if (!running.compareAndSet(false, true)) return

        val thread = Thread(
            {
                runAgentLoop()
            },
            "koma-print-android-worker",
        )
        thread.isDaemon = true
        workerThread = thread
        activeWorker = thread
        thread.start()
    }

    private fun stopForegroundLoop() {
        running.set(false)
        workerThread?.let {
            it.interrupt()
            if (activeWorker === it) activeWorker = null
        }
        workerThread = null
    }

    private fun runAgentLoop() {
        val store = AgentPreferencesStore(this)
        val journalPath = filesDir.toPath().resolve(
            if (BuildConfig.KOMA_PRINT_QA) "koma_print_qa_loopback_journal.properties"
            else "koma_print_journal.properties",
        )
        val journal = FilePrintJournal(storageFile = journalPath)
        val btAdapter = AndroidBluetoothSppAdapter(this)
        val printerTransport: BluetoothSppTransport = if (BuildConfig.KOMA_PRINT_QA) {
            object : BluetoothSppTransport by btAdapter {
                override fun sendRawPayload(
                    device: BluetoothPrinterDevice,
                    payload: ByteArray,
                    onWriteStarting: () -> Unit,
                ) = SppTransmissionResult(
                    success = false,
                    definitelyNotSent = true,
                    errorCode = "qa_print_disabled",
                    errorMessage = "Envio físico indisponível nesta bancada QA.",
                )
            }
        } else {
            btAdapter
        }

        var nextHeartbeat = 0L
        var nextClaim = 0L
        var forcedClaim = true
        var connection: Pair<String, String>? = null
        var wakeup: AndroidPrintWakeup? = null
        var consecutiveErrors = 0
        var consecutiveEmptyCycles = 0
        var bluetoothFailures = 0
        var bluetoothRetryAt = 0L

        try {
            while (running.get() && !Thread.currentThread().isInterrupted) {
                val cfg = store.load()
                if (!cfg.isConfigured) {
                    wakeup?.close()
                    wakeup = null
                    connection = null
                    updateStatusAndNotification(
                        store,
                        "Aguardando login/vinculação do agente KÔMA no aplicativo.",
                    )
                    sleepQuietly(5_000L)
                    continue
                }

                val identity = cfg.backendUrl to cfg.agentToken
                if (identity != connection) {
                    wakeup?.close()
                    wakeup = runCatching { AndroidPrintWakeup(cfg.backendUrl, cfg.agentToken) }.getOrNull()
                    connection = identity
                    nextHeartbeat = 0L
                    nextClaim = 0L
                    consecutiveEmptyCycles = 0
                    forcedClaim = true
                }
                val now = SystemClock.elapsedRealtime()
                val shouldSendHeartbeat = now >= nextHeartbeat
                val shouldClaim = (forcedClaim || now >= nextClaim) && now >= bluetoothRetryAt
                forcedClaim = false
                var errorSleep: Long? = null
                withCycleWakeLock {
                    try {
                        val transport = JdkPrintAgentHttpTransport(
                            baseUrl = cfg.backendUrl,
                            followRedirects = !BuildConfig.KOMA_PRINT_QA,
                        )
                        val apiClient = KomaPrintAgentClient(
                            transport = transport,
                            agentTokenProvider = { cfg.agentToken },
                            agentVersion = "${BuildConfig.VERSION_NAME}-android",
                        )
                        val worker = AndroidPrintWorker(
                            apiClient = apiClient,
                            bluetoothTransport = printerTransport,
                            journal = journal,
                            restaurantDisplayName = cfg.restaurantName,
                        )

                        val outcome = worker.runCycle(
                            preferredPrinterAddress = cfg.preferredPrinterAddress,
                            batchLimit = 5,
                            includeHeartbeat = shouldSendHeartbeat,
                            claimJobs = shouldClaim && !BuildConfig.KOMA_PRINT_QA,
                        )
                        if (shouldSendHeartbeat) {
                            nextHeartbeat = SystemClock.elapsedRealtime() + HEARTBEAT_INTERVAL_MS
                            store.recordBackendContact()
                        }
                        consecutiveErrors = 0
                        if (outcome.waitingForBluetooth) {
                            bluetoothFailures = (bluetoothFailures + 1).coerceAtMost(3)
                            bluetoothRetryAt = SystemClock.elapsedRealtime() + bluetoothReconnectDelayMs(bluetoothFailures)
                            nextClaim = bluetoothRetryAt
                        } else if (outcome.printedAndSentCount > 0) {
                            bluetoothFailures = 0
                            bluetoothRetryAt = 0L
                        }

                        val statusText = when {
                            !outcome.printerDispatchable ->
                                "Aguardando impressora Bluetooth (${cfg.preferredPrinterName.ifBlank { "Kapbom KA-1445" }})"
                            outcome.waitingForBluetooth ->
                                "Impressora indisponível; pedidos preservados. Reconexão automática em ${bluetoothReconnectDelayMs(bluetoothFailures) / 1000}s."
                            outcome.failedJobId != null ->
                                "Conferência necessária: ${outcome.failureReason ?: "envio incerto"}"
                            outcome.printedAndSentCount > 0 ->
                                "Enviado(s) ${outcome.printedAndSentCount} pedido(s) para ${cfg.preferredPrinterName}"
                            else ->
                                "Monitorando pedidos. A impressora é acionada quando há trabalho."
                        }
                        updateStatusAndNotification(store, statusText)

                        if (shouldClaim) {
                            if (outcome.claimedCount > 0 || outcome.executedCommandId != null || outcome.failedJobId != null) {
                                consecutiveEmptyCycles = 0
                            } else {
                                consecutiveEmptyCycles = (consecutiveEmptyCycles + 1).coerceAtMost(10)
                            }

                            val sleepNextMs = when {
                                outcome.waitingForBluetooth -> bluetoothReconnectDelayMs(bluetoothFailures)
                                outcome.failedJobId != null -> ERROR_BASE_BACKOFF_MS
                                outcome.claimedCount >= 5 -> FAST_BATCH_FOLLOWUP_MS
                                outcome.claimedCount > 0 || outcome.executedCommandId != null -> IDLE_POLL_INTERVAL_MS
                                else -> nextIdlePollIntervalMs(
                                    consecutiveEmptyCycles = consecutiveEmptyCycles,
                                    baseIntervalMs = IDLE_POLL_INTERVAL_MS,
                                    maxIntervalMs = MAX_IDLE_POLL_INTERVAL_MS,
                                )
                            }
                            val hasActivity = outcome.claimedCount > 0 || outcome.failedJobId != null || outcome.executedCommandId != null
                            nextClaim = SystemClock.elapsedRealtime() + androidPrintClaimIntervalMs(
                                sleepNextMs, wakeup?.signal?.available == true, hasActivity, outcome.printerDispatchable,
                            )
                        }
                    } catch (revoked: AgentRevokedException) {
                        if (revoked.statusCode == 401) {
                            // A credencial recusada não pode voltar a ser usada após
                            // reinício, permissão Bluetooth ou toque em Ativar.
                            // Se houve novo pareamento, preserve a nova credencial.
                            if (!store.invalidateRevokedCredentials(cfg.agentToken)) {
                                return@withCycleWakeLock
                            }
                            updateStatusAndNotification(
                                store,
                                "Vínculo expirado ou revogado. Reconecte pelo Caixa KÔMA.",
                            )
                        } else {
                            // 403 não prova revogação; preserve o vínculo.
                            if (store.load().agentToken != cfg.agentToken) {
                                return@withCycleWakeLock
                            }
                            store.setAutoStartEnabled(false)
                            updateStatusAndNotification(
                                store,
                                "Acesso à impressão bloqueado pelo servidor. Verifique o Caixa KÔMA.",
                            )
                        }
                        running.set(false)
                        stopSelf()
                    } catch (err: Throwable) {
                        consecutiveErrors = (consecutiveErrors + 1).coerceAtMost(5)
                        val backoff = min(ERROR_BASE_BACKOFF_MS * (1L shl (consecutiveErrors - 1)), MAX_BACKOFF_MS)
                        updateStatusAndNotification(
                            store,
                            "Sem conexão com servidor KÔMA (tentando novamente em ${backoff / 1000}s).",
                        )
                        errorSleep = backoff
                        forcedClaim = true
                    }
                }

                if (!running.get()) break
                if (errorSleep != null) {
                    sleepQuietly(errorSleep)
                } else {
                    val end = min(nextClaim, nextHeartbeat)
                    val waitMs = (end - SystemClock.elapsedRealtime()).coerceAtLeast(250L)
                    forcedClaim = try {
                        val currentWakeup = wakeup
                        if (currentWakeup == null) {
                            sleepQuietly(waitMs)
                            false
                        } else currentWakeup.signal.await(waitMs)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        false
                    }
                }
            }
        } finally {
            wakeup?.close()
        }
    }

    private inline fun withCycleWakeLock(block: () -> Unit) {
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
        val wakeLock = pm?.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "koma:print_dispatch_wakelock",
        )?.apply {
            setReferenceCounted(false)
            runCatching { acquire(120_000L) }
        }
        try {
            block()
        } finally {
            runCatching {
                if (wakeLock?.isHeld == true) {
                    wakeLock.release()
                }
            }
        }
    }

    private fun sleepQuietly(ms: Long) {
        try {
            Thread.sleep(ms.coerceAtLeast(250L))
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    private fun updateStatusAndNotification(store: AgentPreferencesStore, status: String) {
        store.updateLastStatus(status)
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        runCatching {
            nm.notify(NOTIFICATION_ID, buildForegroundNotification(status))
        }
    }

    private fun promoteToForeground(statusText: String) {
        val notification = buildForegroundNotification(statusText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun buildForegroundNotification(contentText: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pendingIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags)

        return Notification.Builder(this, CHANNEL_ID)
            .setContentTitle(applicationInfo.loadLabel(packageManager))
            .setContentText(contentText)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .build()
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "KÔMA Print Automático (Bluetooth 58mm)",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Mantém a impressora térmica Bluetooth 58mm conectada com o celular bloqueado."
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    companion object {
        private const val TAG = "KomaPrintService"

        @Volatile
        private var activeWorker: Thread? = null

        fun isWorkerRunning(): Boolean = activeWorker?.isAlive == true

        const val ACTION_START = "br.com.koma.print.app.action.START"
        const val ACTION_STOP = "br.com.koma.print.app.action.STOP"
        private const val CHANNEL_ID = "koma_print_foreground_channel"
        private const val NOTIFICATION_ID = 5801

        private const val HEARTBEAT_INTERVAL_MS = 30_000L
        private const val IDLE_POLL_INTERVAL_MS = 4_000L
        private const val MAX_IDLE_POLL_INTERVAL_MS = 12_000L
        private const val FAST_BATCH_FOLLOWUP_MS = 800L
        private const val ERROR_BASE_BACKOFF_MS = 4_000L
        private const val MAX_BACKOFF_MS = 20_000L

        fun startService(context: Context) {
            val intent = Intent(context, KomaPrintForegroundService::class.java).apply {
                action = ACTION_START
            }
            context.startForegroundService(intent)
        }

        fun stopService(context: Context) {
            val intent = Intent(context, KomaPrintForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }
    }
}
