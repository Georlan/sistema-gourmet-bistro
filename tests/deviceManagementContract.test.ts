import assert from "node:assert/strict";
import test from "node:test";
import { deviceCurrentState, isDevicePreviewCurrent, readDeviceImpactPreview, supportsTypedDeviceCommands } from "../src/super-admin/deviceManagementContract";

test("prévia exige token e validade, e não aceita confirmação expirada", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const preview = { impact_confirmation_token: "bound-token", preview_expires_at: "2026-12-02T12:05:00Z" };
  assert.deepEqual(readDeviceImpactPreview({ impact_preview: preview }), preview);
  assert.equal(readDeviceImpactPreview({ impact_preview: { warning: "sem assinatura" } }), null);
  assert.equal(isDevicePreviewCurrent(preview, now), true);
  assert.equal(isDevicePreviewCurrent(preview, now + 300_000), false);
});

test("estado atual nunca chama offline ou revogado de funcionando", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const device = { link_state: "active", observed_state: "working", last_seen_at: "2026-12-02T11:55:00Z" };
  assert.equal(deviceCurrentState(device, now), "offline");
  assert.equal(deviceCurrentState({ ...device, online: false }, now), "offline");
  assert.equal(deviceCurrentState({ ...device, online: true, link_state: "revoked" }, now), "revoked");
  assert.equal(deviceCurrentState({ ...device, online: true, working: false }, now), "unverified");
  assert.equal(deviceCurrentState({ ...device, online: true, working: true }, now), "working");
  assert.equal(deviceCurrentState({ ...device, last_seen_at: "2026-12-02T12:00:01Z" }, now), "offline");
});


test("comandos tipados exigem protocolo v2 sem impedir compatibilidade futura", () => {
  assert.equal(supportsTypedDeviceCommands(1), false);
  assert.equal(supportsTypedDeviceCommands(undefined), false);
  assert.equal(supportsTypedDeviceCommands(null), false);
  assert.equal(supportsTypedDeviceCommands(Number.NaN), false);
  assert.equal(supportsTypedDeviceCommands(2), true);
  assert.equal(supportsTypedDeviceCommands(3), true);
});
