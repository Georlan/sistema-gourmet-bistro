package br.com.koma.smartpos.bridge

class TerminalRuntime(
    private val backend: TerminalBackendApi,
    private val coordinator: TerminalCoordinator,
    private val provider: String,
    private val terminalId: String,
) {
    var lastDesiredConfigRev: Int = 0
        private set
    var lastDesiredConfigJson: String? = null
        private set

    fun sendDeviceHeartbeat(
        appVersion: String,
        manufacturer: String,
        model: String,
        sdkVersion: Int,
        hasPlugPag: Boolean,
        osVersion: String? = null,
        appliedConfigRev: Int = 0,
    ): DeviceHeartbeatResponse {
        val payload = DeviceHeartbeatPayload(
            deviceUid = terminalId,
            appVersion = appVersion,
            manufacturer = manufacturer,
            model = model,
            sdkVersion = sdkVersion,
            hasPlugPag = hasPlugPag,
            osVersion = osVersion,
            appliedConfigRev = appliedConfigRev,
        )
        val response = backend.sendDeviceHeartbeat(payload)
        if (response.desiredConfigRev >= lastDesiredConfigRev) {
            lastDesiredConfigRev = response.desiredConfigRev
            if (response.desiredConfigJson != null) {
                lastDesiredConfigJson = response.desiredConfigJson
            }
        }
        return response
    }

    fun runOnce(intentId: String, operationKey: String): TerminalResultAck {
        val command = backend.prepare(
            intentId = intentId,
            provider = provider,
            operationKey = operationKey,
            terminalId = terminalId,
        )
        require(command.intentId == intentId) { "Backend retornou intent divergente" }
        require(command.provider == provider) { "Backend retornou provider divergente" }
        require(command.operationKey == operationKey) { "Backend retornou operationKey divergente" }
        require(command.terminalId == terminalId) { "Backend retornou terminal divergente" }

        val result = coordinator.handle(command)
        return backend.submitResult(command, result)
    }
}
