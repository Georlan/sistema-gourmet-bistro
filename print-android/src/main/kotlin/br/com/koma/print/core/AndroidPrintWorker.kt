package br.com.koma.print.core

fun bluetoothReconnectDelayMs(consecutiveFailures: Int): Long =
    (15_000L * (1L shl (consecutiveFailures - 1).coerceIn(0, 2))).coerceAtMost(60_000L)

fun nextIdlePollIntervalMs(
    consecutiveEmptyCycles: Int,
    baseIntervalMs: Long = 4_000L,
    maxIntervalMs: Long = 12_000L,
): Long {
    val safeBase = baseIntervalMs.coerceAtLeast(1_000L)
    val safeMax = maxIntervalMs.coerceAtLeast(safeBase)
    if (consecutiveEmptyCycles <= 0) return safeBase
    val step = (consecutiveEmptyCycles - 1).coerceAtMost(4)
    val candidate = safeBase + (step.toLong() + 1L) * 2_000L
    return candidate.coerceAtMost(safeMax)
}

data class PrintCycleOutcome(
    val claimedCount: Int = 0,
    val printedAndSentCount: Int = 0,
    val deduplicatedSkipCount: Int = 0,
    val backendConfirmedCount: Int = 0,
    val releasedUntouchedCount: Int = 0,
    val failedJobId: String? = null,
    val failureReason: String? = null,
    val executedCommandId: String? = null,
    val printerDispatchable: Boolean = false,
    val waitingForBluetooth: Boolean = false,
)

/**
 * Orquestrador de ciclo do KÔMA Print Android.
 *
 * Responsabilidades:
 * 1. Sincronizar diagnósticos Bluetooth SPP via `/api/print-agents/heartbeat`.
 * 2. Executar comandos remotos (`test_bluetooth`) solicitados pelo painel KÔMA.
 * 3. Reconciliar ACKs pendentes (`ENVIADO_TRANSPORTE -> CONFIRMADO_BACKEND`) sem reimprimir.
 * 4. Reivindicar lotes (`claim-batch`), projetar para 58 mm (`EscPos58Renderer`), enviar via
 *    RFCOMM (`BluetoothSppTransport`), gravar no `PrintJournal` antes do ACK HTTP e liberar
 *    imediatamente jobs não tocados (`release-batch`) se a impressora desconectar no meio do lote.
 */
class AndroidPrintWorker(
    private val apiClient: KomaPrintAgentClient,
    private val bluetoothTransport: BluetoothSppTransport,
    private val journal: PrintJournal,
    private val restaurantDisplayName: String = "RESTAURANTE KÔMA",
) {
    private val seenNonces = LinkedHashSet<String>()
    var remoteConfigState: AndroidRemoteConfigState = AndroidRemoteConfigState()
        private set
    fun resolvePrinters(preferredAddress: String? = null): List<BluetoothPrinterDevice> {
        val rawPrinters = bluetoothTransport.listPairedSppPrinters()
        if (rawPrinters.isEmpty()) return emptyList()

        val normalizedPreferred = preferredAddress
            ?.takeIf { it.isNotBlank() }
            ?.let { BluetoothPrinterDevice.normalizeMacAddress(it) }

        val defaultCandidate = if (normalizedPreferred != null) {
            // Se a escolhida sumiu, nunca desvie pedidos para outra.
            rawPrinters.firstOrNull { it.normalizedAddress == normalizedPreferred }
        } else {
            // Sem escolha prévia, seleção automática só quando for inequívoca.
            rawPrinters.singleOrNull()?.takeIf { it.eligibleForAutomaticSelection }
        }

        return rawPrinters.map { printer ->
            printer.copy(
                isDefault = defaultCandidate != null && printer.normalizedAddress == defaultCandidate.normalizedAddress,
                configured = true,
            )
        }
    }

    fun selectTargetPrinter(
        printers: List<BluetoothPrinterDevice>,
        preferredAddress: String? = null,
    ): BluetoothPrinterDevice? {
        if (printers.isEmpty()) return null
        val normalizedPreferred = preferredAddress
            ?.takeIf { it.isNotBlank() }
            ?.let { BluetoothPrinterDevice.normalizeMacAddress(it) }

        if (normalizedPreferred != null) {
            return printers.firstOrNull { it.normalizedAddress == normalizedPreferred }
        }
        return printers.firstOrNull { it.isDefault }
    }

    fun reconcilePendingBackendAcks(): Int {
        val pendingEntries = journal.unconfirmedPrintedJobs()
        if (pendingEntries.isEmpty()) return 0

        val batchPairs = pendingEntries.map { it.jobId to it.printerName }
        val response = apiClient.completeBatch(batchPairs)
        val settledIds = (response.confirmedJobIds + response.rejectedJobIds).distinct()
        for (jobId in settledIds) {
            journal.markBackendConfirmed(jobId)
        }
        return response.confirmedJobIds.size
    }

    fun executeRemoteCommand(
        command: AgentCommand,
        printers: List<BluetoothPrinterDevice>,
        preferredAddress: String? = null,
    ): AgentCommandResult {
        if (command.action.trim().lowercase() != "test_bluetooth") {
            val unsupported = AgentCommandResult(
                success = false,
                code = "unsupported_action",
                message = "Ação remota '${command.action}' não suportada no KÔMA Print Android.",
            )
            apiClient.completeCommand(command.id, unsupported, printers)
            return unsupported
        }

        val target = findPrinterForCommand(command, printers, preferredAddress)
        if (target == null) {
            val noPrinter = AgentCommandResult(
                success = false,
                code = "bluetooth_not_paired",
                message = "Nenhuma impressora Bluetooth SPP pareada encontrada no celular.",
            )
            apiClient.completeCommand(command.id, noPrinter, printers)
            return noPrinter
        }

        if (!target.dispatchable) {
            val notReady = AgentCommandResult(
                success = false,
                code = "bluetooth_unavailable",
                message = "Impressora '${target.name}' (${target.normalizedAddress}) não está pronta para envio Bluetooth SPP.",
                printerName = target.name,
            )
            apiClient.completeCommand(command.id, notReady, printers)
            return notReady
        }

        val testPayload = EscPos58Renderer.buildSelfTestPayload(
            restaurantName = restaurantDisplayName,
            printerName = target.name,
            printerAddress = target.normalizedAddress,
            profile = target.profile,
        )
        val tx = bluetoothTransport.sendRawPayload(target, testPayload)
        val result = if (tx.success) {
            AgentCommandResult(
                success = true,
                code = "printed",
                message = "Teste ${target.profile.paperWidthMm}mm enviado para ${target.name} (${target.normalizedAddress}). Confira o papel fisicamente.",
                printerName = target.name,
            )
        } else {
            AgentCommandResult(
                success = false,
                code = tx.errorCode ?: "bluetooth_send_failed",
                message = tx.errorMessage ?: "Falha ao transmitir teste para ${target.name}.",
                printerName = target.name,
            )
        }
        apiClient.completeCommand(command.id, result, printers)
        return result
    }

    fun executeRemoteDeviceCommand(
        command: RemoteDeviceCommand,
        printers: List<BluetoothPrinterDevice>,
        preferredAddress: String? = null,
    ): AgentCommandResult {
        if (command.minProtocolVersion > PRINT_ANDROID_PROTOCOL_VERSION) {
            val incompatible = AgentCommandResult(
                success = false,
                code = "incompatible_protocol_version",
                message = "App Android na versão de protocolo $PRINT_ANDROID_PROTOCOL_VERSION; comando exige >= ${command.minProtocolVersion}.",
            )
            apiClient.completeRemoteCommand(command.id, incompatible, printers)
            return incompatible
        }

        if (command.nonce.isNotBlank() && !seenNonces.add(command.nonce)) {
            val replayed = AgentCommandResult(
                success = false,
                code = "replayed_nonce",
                message = "Comando com nonce repetido recusado.",
            )
            apiClient.completeRemoteCommand(command.id, replayed, printers)
            return replayed
        }
        if (seenNonces.size > 256) {
            val first = seenNonces.firstOrNull()
            if (first != null) seenNonces.remove(first)
        }

        val normalizedType = command.commandType.trim().lowercase()
        val result: AgentCommandResult = when (normalizedType) {
            "test_bluetooth" -> {
                val legacyCmd = AgentCommand(
                    id = command.id,
                    action = "test_bluetooth",
                    printerName = MinimalJson.nullableString(command.paramsJson, "printer_name"),
                    printerUri = MinimalJson.nullableString(command.paramsJson, "printer_uri"),
                )
                val target = findPrinterForCommand(legacyCmd, printers, preferredAddress)
                if (target == null) {
                    AgentCommandResult(
                        success = false,
                        code = "bluetooth_not_paired",
                        message = "Nenhuma impressora Bluetooth SPP pareada encontrada no celular.",
                    )
                } else if (!target.dispatchable) {
                    AgentCommandResult(
                        success = false,
                        code = "bluetooth_unavailable",
                        message = "Impressora '${target.name}' (${target.normalizedAddress}) não está pronta para envio Bluetooth SPP.",
                        printerName = target.name,
                    )
                } else {
                    val testPayload = EscPos58Renderer.buildSelfTestPayload(
                        restaurantName = restaurantDisplayName,
                        printerName = target.name,
                        printerAddress = target.normalizedAddress,
                        profile = target.profile,
                    )
                    val tx = bluetoothTransport.sendRawPayload(target, testPayload)
                    if (tx.success) {
                        AgentCommandResult(
                            success = true,
                            code = "printed",
                            message = "Teste ${target.profile.paperWidthMm}mm enviado para ${target.name} (${target.normalizedAddress}).",
                            printerName = target.name,
                            evidenceJson = "{\"printer_name\":${KomaPrintAgentClient.jsonString(target.name)},\"paper_width_mm\":${target.profile.paperWidthMm}}",
                        )
                    } else {
                        AgentCommandResult(
                            success = false,
                            code = tx.errorCode ?: "bluetooth_send_failed",
                            message = tx.errorMessage ?: "Falha ao transmitir teste para ${target.name}.",
                            printerName = target.name,
                        )
                    }
                }
            }
            "request_diagnostics" -> {
                val pendingAckCount = journal.unconfirmedPrintedJobs().size
                val dispatchableCount = printers.count { it.dispatchable }
                val readyCount = printers.count { it.ready }
                AgentCommandResult(
                    success = true,
                    code = "diagnostics_collected",
                    message = "Diagnóstico Android coletado ($dispatchableCount despachável(is), $pendingAckCount ACK pendente).",
                    evidenceJson = "{\"protocol_version\":$PRINT_ANDROID_PROTOCOL_VERSION,\"paired_count\":${printers.size},\"dispatchable_count\":$dispatchableCount,\"ready_count\":$readyCount,\"pending_ack_count\":$pendingAckCount,\"applied_config_rev\":${remoteConfigState.appliedConfigRev}}",
                )
            }
            "sync_config", "update_print_config" -> {
                val desiredBody = MinimalJson.nullableObject(command.paramsJson, "desired_config") ?: command.paramsJson
                val paperWidth = MinimalJson.nullableInt(desiredBody, "paper_width")
                val pollingProfile = MinimalJson.nullableString(desiredBody, "polling_profile")?.lowercase()
                val preferredBt = MinimalJson.nullableString(desiredBody, "preferred_printer_address")
                val rev = MinimalJson.nullableInt(command.paramsJson, "desired_config_rev")
                    ?: MinimalJson.nullableInt(desiredBody, "desired_config_rev")
                    ?: (remoteConfigState.appliedConfigRev + 1)

                if (paperWidth != null && paperWidth !in listOf(58, 80)) {
                    AgentCommandResult(
                        success = false,
                        code = "invalid_config_param",
                        message = "paper_width inválido para impressão Android (use 58 ou 80).",
                    )
                } else if (pollingProfile != null && pollingProfile !in listOf("fast", "balanced", "eco", "economic")) {
                    AgentCommandResult(
                        success = false,
                        code = "invalid_config_param",
                        message = "polling_profile inválido: $pollingProfile.",
                    )
                } else {
                    val updatedWidth = paperWidth ?: remoteConfigState.paperWidthMm
                    val updatedProfile = pollingProfile ?: remoteConfigState.pollingProfile
                    val updatedPreferred = preferredBt ?: remoteConfigState.preferredPrinterAddress
                    val nextRev = maxOf(remoteConfigState.appliedConfigRev, rev)
                    val hash = "${updatedProfile}_${updatedWidth}_${updatedPreferred.orEmpty()}"
                    remoteConfigState = AndroidRemoteConfigState(
                        pollingProfile = updatedProfile,
                        paperWidthMm = updatedWidth,
                        preferredPrinterAddress = updatedPreferred,
                        appliedConfigRev = nextRev,
                        appliedConfigHash = hash,
                    )
                    AgentCommandResult(
                        success = true,
                        code = "config_applied",
                        message = "Configuração Android aplicada (rev $nextRev).",
                        evidenceJson = "{\"applied_config_rev\":$nextRev,\"applied_config_hash\":${KomaPrintAgentClient.jsonString(hash)},\"paper_width\":$updatedWidth,\"polling_profile\":${KomaPrintAgentClient.jsonString(updatedProfile)}}",
                    )
                }
            }
            "recover_communication" -> {
                val refreshed = resolvePrinters(preferredAddress)
                val syncedAcks = reconcilePendingBackendAcks()
                val dispatchableCount = refreshed.count { it.dispatchable }
                AgentCommandResult(
                    success = true,
                    code = "communication_recovered",
                    message = "Bluetooth SPP reavaliado ($dispatchableCount despachável(is), $syncedAcks ACK(s) reconciliados).",
                    evidenceJson = "{\"paired_count\":${refreshed.size},\"dispatchable_count\":$dispatchableCount,\"reconciled_acks\":$syncedAcks}",
                )
            }
            "request_app_update", "request_managed_install_action", "install_app", "uninstall_app" -> {
                AgentCommandResult(
                    success = false,
                    code = "requires_local_confirmation",
                    message = "Ação '$normalizedType' requer confirmação local do operador no Android (instalação/desinstalação silenciosa não é permitida pelo sistema operacional fora de MDM Device Owner).",
                    requiresLocalConfirmation = true,
                    evidenceJson = "{\"requires_local_confirmation\":true,\"os_family\":\"android\",\"action\":${KomaPrintAgentClient.jsonString(normalizedType)}}",
                )
            }
            else -> {
                AgentCommandResult(
                    success = false,
                    code = "unsupported_action",
                    message = "Ação remota '${command.commandType}' não suportada no KÔMA Print Android.",
                )
            }
        }

        apiClient.completeRemoteCommand(command.id, result, printers)
        return result
    }

    fun runCycle(
        preferredPrinterAddress: String? = null,
        batchLimit: Int = 5,
        includeHeartbeat: Boolean = true,
        claimJobs: Boolean = true,
    ): PrintCycleOutcome {
        val printers = resolvePrinters(preferredPrinterAddress)
        var executedCommandId: String? = null

        if (includeHeartbeat) {
            val hb = apiClient.heartbeat(
                printers = printers,
                appliedConfigRev = remoteConfigState.appliedConfigRev,
                appliedConfigHash = remoteConfigState.appliedConfigHash,
            )
            if (hb.command != null) {
                executeRemoteCommand(hb.command, printers, preferredPrinterAddress)
                executedCommandId = hb.command.id
            }
            for (remoteCmd in hb.remoteCommands) {
                apiClient.ackRemoteCommand(remoteCmd.id)
                executeRemoteDeviceCommand(remoteCmd, printers, preferredPrinterAddress)
                if (executedCommandId == null) {
                    executedCommandId = remoteCmd.id
                }
            }
        }

        val reconciledCount = reconcilePendingBackendAcks()
        val targetPrinter = selectTargetPrinter(printers, preferredPrinterAddress)
        if (targetPrinter == null || !targetPrinter.dispatchable) {
            return PrintCycleOutcome(
                backendConfirmedCount = reconciledCount,
                executedCommandId = executedCommandId,
                printerDispatchable = false,
            )
        }

        if (!claimJobs) return PrintCycleOutcome(
            backendConfirmedCount = reconciledCount,
            executedCommandId = executedCommandId,
            printerDispatchable = true,
        )
        val claimedJobs = apiClient.claimBatch(limit = batchLimit)
        if (claimedJobs.isEmpty()) {
            return PrintCycleOutcome(
                claimedCount = 0,
                backendConfirmedCount = reconciledCount,
                executedCommandId = executedCommandId,
                printerDispatchable = true,
            )
        }

        val completedPairs = mutableListOf<Pair<String, String>>()
        val untouchedJobIds = mutableListOf<String>()
        var failedJob: Pair<String, String>? = null
        var waitingForBluetooth = false
        var printedCount = 0
        var deduplicatedSkipCount = 0

        for ((index, job) in claimedJobs.withIndex()) {
            if (journal.get(job.id)?.stage == PrintReceiptStage.ENVIO_INCERTO) {
                failedJob = job.id to "Envio incerto: confira o papel; use reimpressão explícita se necessário."
                untouchedJobIds.addAll(claimedJobs.drop(index + 1).map { it.id })
                break
            }
            if (journal.hasReachedTransport(job.id, job.idempotencyKey)) {
                // Prevenção de duplicidade: job já foi enviado ao Bluetooth anteriormente.
                // Apenas reconfirma no backend sem reimprimir fisicamente.
                deduplicatedSkipCount++
                completedPairs.add(job.id to targetPrinter.name)
                continue
            }

            journal.recordReceivedLocal(
                jobId = job.id,
                idempotencyKey = job.idempotencyKey,
                printerName = targetPrinter.name,
            )

            val escPosBytes = EscPos58Renderer.buildEscPosPayload(
                payloadText = job.payloadText,
                profile = targetPrinter.profile,
            )

            val txResult = bluetoothTransport.sendRawPayload(targetPrinter, escPosBytes) {
                journal.recordTransportUncertain(job.id, job.idempotencyKey, targetPrinter.name)
            }
            if (txResult.success) {
                journal.recordSentToTransport(
                    jobId = job.id,
                    idempotencyKey = job.idempotencyKey,
                    printerName = targetPrinter.name,
                )
                printedCount++
                completedPairs.add(job.id to targetPrinter.name)
            } else {
                val reason = txResult.errorMessage
                    ?: "Falha ao enviar comando ESC/POS via Bluetooth SPP para ${targetPrinter.name}"
                if (txResult.definitelyNotSent) {
                    waitingForBluetooth = true
                    untouchedJobIds.add(job.id)
                } else {
                    journal.recordTransportUncertain(job.id, job.idempotencyKey, targetPrinter.name)
                    failedJob = job.id to reason
                }
                for (remainingIdx in (index + 1) until claimedJobs.size) {
                    untouchedJobIds.add(claimedJobs[remainingIdx].id)
                }
                break
            }
        }

        var newlyConfirmedCount = reconciledCount
        if (completedPairs.isNotEmpty()) {
            val completeRes = apiClient.completeBatch(completedPairs)
            val settledIds = (completeRes.confirmedJobIds + completeRes.rejectedJobIds).distinct()
            for (jobId in settledIds) {
                journal.markBackendConfirmed(jobId)
            }
            newlyConfirmedCount += completeRes.confirmedJobIds.size
        }

        if (failedJob != null) {
            apiClient.failJob(failedJob.first, failedJob.second, transportUncertain = true)
        }

        var releasedCount = 0
        if (untouchedJobIds.isNotEmpty()) {
            releasedCount = apiClient.releaseBatch(untouchedJobIds).size
        }

        return PrintCycleOutcome(
            claimedCount = claimedJobs.size,
            printedAndSentCount = printedCount,
            deduplicatedSkipCount = deduplicatedSkipCount,
            backendConfirmedCount = newlyConfirmedCount,
            releasedUntouchedCount = releasedCount,
            failedJobId = failedJob?.first,
            failureReason = failedJob?.second,
            waitingForBluetooth = waitingForBluetooth,
            executedCommandId = executedCommandId,
            printerDispatchable = true,
        )
    }

    private fun findPrinterForCommand(
        command: AgentCommand,
        printers: List<BluetoothPrinterDevice>,
        preferredAddress: String?,
    ): BluetoothPrinterDevice? {
        val requestedUri = command.printerUri?.trim()?.takeIf { it.isNotEmpty() }
        if (requestedUri != null) {
            val normalizedMac = BluetoothPrinterDevice.normalizeMacAddress(requestedUri)
            printers.firstOrNull {
                it.uri.equals(requestedUri, ignoreCase = true) ||
                    it.normalizedAddress.equals(normalizedMac, ignoreCase = true)
            }?.let { return it }
        }
        val requestedName = command.printerName?.trim()?.takeIf { it.isNotEmpty() }
        if (requestedName != null) {
            printers.firstOrNull { it.name.equals(requestedName, ignoreCase = true) }?.let { return it }
        }
        return selectTargetPrinter(printers, preferredAddress)
    }
}
