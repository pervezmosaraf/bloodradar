const endpoint = "https://api.brevo.com/v3/smtp/statistics/aggregatedReport?days=7";
const metrics = ["requests", "delivered", "hardBounces", "softBounces", "blocked"];

export async function readBrevoReport(key: string | undefined, request = fetch) {
  const token = key?.trim();
  if (!token) return "Delivery reporting is not connected.";
  const signal = AbortSignal.timeout(15000);
  try {
    const res = await request(endpoint, {
      headers: { "api-key": token, Accept: "application/json" },
      cache: "no-store", redirect: "error", signal,
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => null);
      // Never send provider messages, IPs or credentials back to the client.
      if (/ip address|unauthori[sz]ed ip|whitelist/i.test(detail?.message ?? ""))
        return "Brevo blocked the server IP. Review authorized IPs in Brevo.";
      if (res.status === 401) return "Brevo rejected the API credentials (401).";
      if (res.status === 403) return "Brevo denied report access (403).";
      if (res.status === 429) return "Brevo rate limit reached. Try again later.";
      return "Brevo report failed (HTTP " + res.status + ").";
    }
    const data = await res.json().catch(() => null);
    if (!metrics.every(k => Number.isSafeInteger(data?.[k]) && data[k] >= 0))
      return "Unexpected Brevo report format.";
    return metrics.map(k => k + " " + data[k]).join(" · ");
  } catch {
    return signal.aborted ? "Brevo report timed out." : "Could not connect to Brevo.";
  }
}
