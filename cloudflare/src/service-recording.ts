import { type Env, randomHex } from "./env";
import { CallRecorder } from "./recordings";
import type { ServiceVoiceAdmission } from "./service-voice-admission";

// Service is half-duplex. Only include recognized turns after screening them.
// Omit an entire utterance when timestamps cannot isolate private digits.
export function safeTurn(text: string, caller: boolean): boolean {
  const clean = text.normalize("NFKC").toLowerCase().replace(/[\u0591-\u05c7\u200b-\u200f]/g, "");
  if (!/\p{L}/u.test(clean) || /@|סיסמ|מספר (?:ה?כרטיס|ה?אשראי|זהות)|פרטי (?:ה?כרטיס|ה?אשראי|תשלום)|קוד (?:אימות|סודי|אבטחה)|ספרות|בגב הכרטיס|cvv|cvc|otp|pin code|password|card number|security code|expir|verification code/i.test(clean)) return false;
  if (/(?:\p{Nd}[\s.,()\-/]*){5}/u.test(clean)) return false;
  if (caller && /\p{Nd}|כרטיס|אשראי|תוקף|קוד|סי וי|credit|card|debit/u.test(clean)) return false;
  const words = clean.split(/[^\p{L}]+/u).filter(Boolean);
  const numbers = words.filter(w => /^(?:ו?(?:אפס|אחת|אחד|שתיים|שתים|שניים|שנים|שלושה?|ארבעה?|חמשה?|חמישה|שישה?|שש|שבעה?|שמונה|תשעה?|עשרה?|מאה|מאתיים|מאות|אלף|עשרים|שלושים|ארבעים|חמישים|שישים|שבעים|שמונים|תשעים)|zero|one|two|three|four|five|six|seven|eight|nine|hundred)$/u.test(w));
  return caller ? numbers.length < 2 && numbers.length < words.length : numbers.length < 10;
}

/** Separate CRM audio for each verified service visit. Never create a lesson,
 * transcript, allocation or payment. Only socket frames played during the
 * assistant conversation belong here, never the PBX payment module. */
export class ServiceRecording {
  private recorder?: CallRecorder;
  private readonly id: string;
  private readonly customerId: string;
  private lastAnswer?: string;

  constructor(private env: Env, private callId: string, admission: ServiceVoiceAdmission) {
    this.id = `service-faq:${admission.runs}:${callId}`;
    this.customerId = admission.customerId;
    if (env.RECORD_PHONE_CALLS !== "1" || !env.VOICEMAIL_AUDIO || !callId ||
        admission.state !== "consumed" || ![1,2].includes(admission.runs) ||
        !this.customerId || this.customerId.startsWith("anonymous-")) return;
    // A duplicate callback must never overwrite an earlier successful upload.
    this.recorder = new CallRecorder(env, `recordings/service-faq/${randomHex(16)}.ulaw`);
  }

  receive(utterance: Uint8Array, heard: string) {
    // Append sequentially rather than overlapping the caller's final 200 ms
    // with the reply through CallRecorder's full-duplex microphone buffer.
    if (this.recorder && safeTurn(heard, true)) this.recorder.send(utterance);
  }

  send(frame: Uint8Array, text: string) {
    if (!this.recorder) return;
    if (this.lastAnswer !== text) {
      if (!safeTurn(text, false)) return;
      this.lastAnswer = text;
    }
    this.recorder.send(frame);
  }

  async finish() {
    const recorder = this.recorder;
    this.recorder = undefined;
    this.lastAnswer = undefined;
    if (!recorder) return;
    try {
      const verified = await this.env.DB.prepare(`SELECT 1 FROM call_customers c JOIN customers p ON p.id=c.customer_id
        WHERE c.call_id=? AND c.customer_id=? AND c.channel='phone'
        AND NOT EXISTS (SELECT 1 FROM call_recordings WHERE call_id=?)`)
        .bind(this.callId, this.customerId, this.id).first();
      if (verified) await recorder.finish(this.id, "service-faq", this.customerId);
    } catch { console.warn("Service recording unavailable"); }
  }
}
