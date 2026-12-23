package br.com.koma.smartpos.bridge

enum class CommandMode { CHARGE, RECONCILE, TERMINAL }
enum class PaymentOutcome { APPROVED, DECLINED, PENDING, TIMEOUT, ERROR }

data class TerminalCommand(
    val intentId: String,
    val restauranteId: Int,
    val provider: String,
    val operationKey: String,
    val terminalId: String,
    val amountMinor: Long,
    val method: String,
    val mode: CommandMode,
    val shouldExecute: Boolean,
)

data class TerminalPaymentResult(
    val outcome: PaymentOutcome,
    val reference: String? = null,
    val message: String? = null,
)

data class LocalOperation(
    val intentId: String,
    val provider: String,
    val operationKey: String,
    val terminalId: String,
    val started: Boolean = true,
    val lastResult: TerminalPaymentResult? = null,
)

data class DeviceHeartbeatPayload(
    val deviceUid: String,
    val appVersion: String,
    val manufacturer: String,
    val model: String,
    val sdkVersion: Int,
    val hasPlugPag: Boolean,
    val osVersion: String? = null,
    val deviceType: String? = null,
    val appliedConfigRev: Int = 0,
    val capabilities: List<String> = emptyList(),
)

data class DeviceHeartbeatResponse(
    val status: String,
    val deviceId: String? = null,
    val linkState: String = "active",
    val observedState: String = "working",
    val desiredConfigRev: Int = 0,
    val desiredConfigJson: String? = null,
    val configSyncNeeded: Boolean = false,
)
