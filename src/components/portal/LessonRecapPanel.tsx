import { useEffect, useState } from "react";
import type { LessonRecap, LessonRecapResponse, RecapEmailDeliveryStatus } from "../../lessonRecap";
import { portalRequest, PortalError } from "./portalApi";
import { LessonRecapContent } from "./LessonRecapContent";

type State = { key: string; mode: "loading" | "ready" | "error"; recap?: LessonRecap | null; delivery?: RecapEmailDeliveryStatus };
export function LessonRecapPanel({ token, callId, refreshKey }: { token: string; callId?: string; refreshKey?: string }) {
  const [retry, setRetry] = useState(0);
  const key = `${token}\0${callId ?? "latest"}\0${refreshKey ?? ""}\0${retry}`;
  const [state, setState] = useState<State>({ key, mode: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ key, mode: "loading" });
    const path = "/v1/portal/learning/recap" + (callId ? "?call_id=" + encodeURIComponent(callId) : "");
    void portalRequest<LessonRecapResponse>(path, token, undefined, undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setState({ key, mode: "ready", recap: value.recap, delivery: value.email_delivery }); })
      .catch(error => { if (!controller.signal.aborted) setState(error instanceof PortalError && error.status === 404
        ? { key, mode: "ready", recap: null } : { key, mode: "error" }); });
    return () => controller.abort();
  }, [key, callId, token]);
  // Never display a previous learner/session's stale result between renders.
  if (state.key !== key || state.mode === "loading") return <p className="lr-load" role="status">טוענים את סיכום השיעור וההכנה...</p>;
  if (state.mode === "error") return <p className="lr-load" role="status">הסיכום לא נטען כרגע. <button className="sk-link" onClick={() => setRetry(n => n + 1)}>לנסות שוב</button></p>;
  if (!state.recap) return <p className="lr-load">{callId ? "לא נשמר סיכום מילים מפורט לשיחה הזאת." : "אחרי שיעור אנגלית עם תכנית לימוד שמורה, הסיכום והמילים להכנה יופיעו כאן."}</p>;
  const delivery=state.delivery;
  const deliveryCopy=delivery?.status==="sent" ? "הסיכום הועבר לספק המייל לשליחה. מומלץ לבדוק גם בתיקיית דואר זבל."
    : delivery?.status==="unknown" ? "לא התקבל אישור שליחה במייל. הסיכום זמין כאן."
    : delivery?.status==="canceled" ? "בקשת המייל בוטלה."
    : delivery ? "בקשת המייל נקלטה, ממתינים לאישור השליחה." : "";
  return <><LessonRecapContent recap={state.recap} />{delivery && <p className="lr-note" role="status">{deliveryCopy}{(delivery.status==="pending"||delivery.status==="sending") && <> <button className="sk-link" onClick={()=>setRetry(n=>n+1)}>בדיקת עדכון</button></>}</p>}</>;
}
