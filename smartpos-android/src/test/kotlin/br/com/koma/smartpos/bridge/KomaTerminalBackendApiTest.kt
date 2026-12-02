package br.com.koma.smartpos.bridge

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class KomaTerminalBackendApiTest {
    private class FakeTransport(private val responses: ArrayDeque<HttpResponsePayload>) : HttpTransport {
        val requests = mutableListOf<Pair<String, String>>()
        override fun post(path: String, body: String): HttpResponsePayload {
            requests += path to body
            return responses.removeFirst()
        }
    }

    @Test
    fun mapsPrepareResponseAndConvertsAmountToMinorUnits() {
        val transport = FakeTransport(
            ArrayDeque(
                listOf(
                    HttpResponsePayload(
                        200,
                        """{"intent_id":"intent-1","restaurante_id":7,"provider":"pagbank","operation_key":"operation-123","terminal_id":"POS-01","amount":"42.50","method":"credito","mode":"charge","should_execute":true,"financial_effect":false}""",
                    )
                )
            )
        )
        val api = KomaTerminalBackendApi(transport)

        val command = api.prepare("intent-1", "pagbank", "operation-123", "POS-01")
        assertEquals(4250, command.amountMinor)
        assertEquals(CommandMode.CHARGE, command.mode)
        assertTrue(command.shouldExecute)
        assertTrue(transport.requests.single().first.endsWith("/preparar-terminal"))
    }

    @Test
    fun postsNormalizedTerminalResult() {
        val transport = FakeTransport(
            ArrayDeque(
                listOf(HttpResponsePayload(200, """{"intent_id":"intent-1","status":"aprovada","replayed":false,"mesa_liberada":true}"""))
            )
        )
        val api = KomaTerminalBackendApi(transport)
        val command = TerminalCommand(
            intentId = "intent-1",
            restauranteId = 7,
            provider = "pagbank",
            operationKey = "operation-123",
            terminalId = "POS-01",
            amountMinor = 4250,
            method = "credito",
            mode = CommandMode.CHARGE,
            shouldExecute = true,
        )

        val ack = api.submitResult(
            command,
            TerminalPaymentResult(PaymentOutcome.APPROVED, reference = "pb-123", message = "ok"),
        )
        assertEquals("aprovada", ack.status)
        assertTrue(ack.tableReleased)
        val body = transport.requests.single().second
        assertTrue(body.contains("\"outcome\":\"approved\""))
        assertTrue(body.contains("\"reference\":\"pb-123\""))
    }

    @Test
    fun sendsLightweightDeviceHeartbeatAndReadsDesiredConfig() {
        val transport = FakeTransport(
            ArrayDeque(
                listOf(
                    HttpResponsePayload(
                        200,
                        """{"status":"ok","device_id":"dev-pos-1","link_state":"active","observed_state":"working","desired_config_rev":3,"config_sync_needed":true,"desired_config":{"polling_profile":"balanced"}}""",
                    )
                )
            )
        )
        val api = KomaTerminalBackendApi(transport)
        val res = api.sendDeviceHeartbeat(
            DeviceHeartbeatPayload(
                deviceUid = "POS-01",
                appVersion = "0.4.0",
                manufacturer = "PAX",
                model = "A930",
                sdkVersion = 30,
                hasPlugPag = true,
                osVersion = "11",
            )
        )
        assertEquals("ok", res.status)
        assertEquals("dev-pos-1", res.deviceId)
        assertEquals(3, res.desiredConfigRev)
        assertTrue(res.configSyncNeeded)
        assertEquals("""{"polling_profile":"balanced"}""", res.desiredConfigJson)
        val (path, body) = transport.requests.single()
        assertEquals("/auth/smartpos/device/heartbeat", path)
        assertTrue(body.contains("\"has_plugpag\":true"))
        assertTrue(body.contains("\"device_type\":\"smartpos_terminal\""))
    }
}
