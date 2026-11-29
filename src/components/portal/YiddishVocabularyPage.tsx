import React, { useCallback, useEffect, useState } from "react";
import { VocabularyPage } from "./VocabularyPage";
import { portalRequest, type Account, type Material } from "./portalApi";

const path = "/v1/portal/learning/yiddish/materials";
type Lists = { materials: Material[]; active_id: string };

export function YiddishVocabularyPage({ account, token }: { account: Account; token: string }) {
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await portalRequest<Lists>(path, token, undefined, undefined, signal);
    if (!signal?.aborted) setLists(next);
  }, [token]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(() => { if (!controller.signal.aborted) setError("טעינת הרשימות ביידיש התעכבה."); });
    return () => controller.abort();
  }, [load]);
  const update = async (action: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await action(); await load(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : "לא הצלחנו לעדכן את הרשימה."); return false; }
    finally { setBusy(false); }
  };
  return <>
    {error && <p role="alert">{error} {!lists && <button className="sk-link" onClick={() => void update(async () => {})}>ננסה שוב</button>}</p>}
    {lists ? <fieldset disabled={busy} className="sk-content-fieldset"><VocabularyPage
      account={account} token={token} language="yi" materials={lists.materials} activeMaterial={lists.active_id}
      onSave={(name, words) => update(() => portalRequest(path, token, { name, words }))}
      onActivate={id => void update(() => portalRequest(path, token, { id }, "PUT"))}
      onDelete={id => void update(() => portalRequest(path + "/" + id, token, undefined, "DELETE"))}
    /></fieldset> : !error && <p role="status">טוענים את הרשימות ביידיש…</p>}
  </>;
}
