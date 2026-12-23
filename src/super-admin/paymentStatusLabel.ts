export function formatPaymentProviderName(provider?: string | null): string | null {
  const norm = String(provider || "").trim().toLowerCase();
  if (!norm) return null;
  if (norm === "pagbank") return "PagBank";
  if (norm === "mercado_pago" || norm === "mercadopago") return "Mercado Pago";
  if (norm === "direct_pix" || norm === "pix_direto") return "Pix direto";
  if (norm === "multiple") return "Múltiplos provedores";
  return provider || null;
}

export function paymentStatusLabel(
  status?: string | null,
  provider?: string | null,
): string {
  const providerName = formatPaymentProviderName(provider);
  if (status === "connected") {
    return providerName ? `${providerName} conectado` : "Pagamento online conectado";
  }
  if (status === "disconnected") {
    return providerName ? `${providerName} desconectado` : "Desconectado";
  }
  if (status === "pending") {
    return providerName ? `${providerName} pendente` : "Pendente";
  }
  return "Não informado";
}
