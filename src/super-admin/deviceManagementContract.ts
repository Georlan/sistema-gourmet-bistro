import { parseBackendTimestamp } from "../utils/dateTime";

export type DeviceImpactPreview = {
  impact_confirmation_token: string;
  preview_expires_at: string;
  warning?: string;
  impact_summary?: { summary?: string };
};

export function readDeviceImpactPreview(value: unknown): DeviceImpactPreview | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const preview = (record.impact_preview || record) as Partial<DeviceImpactPreview>;
  return typeof preview.impact_confirmation_token === "string"
    && typeof preview.preview_expires_at === "string"
    ? preview as DeviceImpactPreview : null;
}

export function isDevicePreviewCurrent(preview: DeviceImpactPreview | null, now = Date.now()): boolean {
  const expiry = parseBackendTimestamp(preview?.preview_expires_at);
  return Boolean(preview?.impact_confirmation_token && expiry && expiry.getTime() > now);
}

export function deviceCurrentState(device: {
  online?: boolean; working?: boolean; observed_state: string; link_state: string;
  last_seen_at?: string | null; current_state?: string;
}, now = Date.now()): string {
  if (device.link_state === "revoked") return "revoked";
  if (device.link_state === "disabled") return "disabled";
  const lastSeen = parseBackendTimestamp(device.last_seen_at);
  const fresh = Boolean(lastSeen && now - lastSeen.getTime() >= 0 && now - lastSeen.getTime() <= 90_000);
  if (device.online === false || (!fresh && device.online !== true)) return "offline";
  // Never promote an old working observation over the current server projection.
  if (device.working === false && device.observed_state === "working") return "unverified";
  return device.current_state || device.observed_state || "unverified";
}


export function supportsTypedDeviceCommands(protocolVersion: number | null | undefined): boolean {
  return Number.isInteger(protocolVersion) && Number(protocolVersion) >= 2;
}
