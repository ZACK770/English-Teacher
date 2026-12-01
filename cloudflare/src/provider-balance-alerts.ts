import { normalizePhone } from "./callbacks";
import type { Env } from "./env";
import { refreshProviderFunding } from "./provider-balances";
import { campaignExternalId } from "./technoline-campaign";

export const PROVIDER_BALANCE_CRON = "0 8 * * *";

export async function dispatchProviderBalanceAlerts(env: Env, scheduledAt: number) {
  const phone = normalizePhone(env.PROVIDER_BALANCE_ALERT_TO ?? "");
  if (!phone || !env.TLIVR_SYSTEM_API_KEY) return;
  const day = new Date(scheduledAt).toISOString().slice(0, 10);
  const rows = await refreshProviderFunding(env, scheduledAt);
  await Promise.all(rows.map(async row => {
    if (row.status === "invoiced") return;
    const provider = row.id === "openrouter" ? "אופן ראוטר" : "סוניוקס";
    let message: string;
    if (row.daysLeft !== null && row.daysLeft < 3) {
      message = row.daysLeft === 0 ? "היתרה אזלה." :
        row.daysLeft < 1 ? "נותרה יתרה לפחות מיום אחד." :
          `נותרו כ-${Math.min(2.9, Math.round(row.daysLeft * 10) / 10)} ימי שימוש.`;
    } else if (row.status !== "account-balance" || !row.usage) {
      message = "נתוני היתרה או השימוש לא התעדכנו. אין צפי זמין.";
    } else return;
    const claim = await env.DB.prepare("INSERT INTO provider_balance_alerts (provider, utc_day) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING provider")
      .bind(row.id, day).first("provider");
    if (!claim) return;
    try {
      const response = await fetch("https://api.tlivr.com/campaignApi.php", {
        method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
        redirect: "error", signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          action: "campaignRun", apiKey: env.TLIVR_SYSTEM_API_KEY, phones: [phone],
          title: "התראת יתרה ספיקול", messagesType: "audioFile", audioText: `ספיקול, ${provider}. ${message}`,
          externalID: campaignExternalId(`balance-${row.id}`), dialRetries: 1, reasonableHours: "yes",
        }),
      });
      const result = await response.json<{ status?: string; errorCode?: string | number }>();
      if (response.ok && result.status?.toUpperCase() === "OK" && String(result.errorCode) === "0") return;
    } catch {
      // An ambiguous outcome still consumes the day's claim.
    }
    console.warn("Provider balance call not confirmed", row.id);
  }));
}
