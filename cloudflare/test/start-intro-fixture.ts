import type { DatabaseSync } from "node:sqlite";
export function enableStartIntro(sql:DatabaseSync) {
  sql.exec("UPDATE start_intro_policy SET enabled=1; UPDATE plans SET included_minutes=180 WHERE id='school-step'; UPDATE console_records SET body=json_set(body,'$.minutes',180,'$.monthly_minutes',180,'$.first_month_price_ils',25) WHERE kind='packages' AND id='school-step';");
}
