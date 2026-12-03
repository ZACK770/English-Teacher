import type { DatabaseSync } from "node:sqlite";

export function enableStartIntro(sql: DatabaseSync) {
  sql.exec("UPDATE start_intro_policy SET enabled=1 WHERE id=1 AND enabled=0");
}
