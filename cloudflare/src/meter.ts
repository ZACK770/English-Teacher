import type { Settings } from "./env";
import type { LessonSummary, Observation, UsageTotals } from "./progress";

const number = (v: unknown) => Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0;
function modality(details: unknown, name: string): number {
  if (!Array.isArray(details)) return 0;
  return details.filter((d) => d && String(d.modality ?? "").toUpperCase() === name).reduce((n, d) => n + number(d.tokenCount), 0);
}

export class SessionMeter {
  learnerTurns = 0;
  tutorTurns = 0;
  observations: Observation[] = [];
  lessonSummary: LessonSummary | null = null;
  transcript: { role: string; text: string }[] = [];
  inputAudioBytes = 0;
  outputAudioBytes = 0;
  private inputText = 0;
  private inputAudio = 0;
  private outputText = 0;
  private outputAudio = 0;
  private thoughts = 0;
  private cascade = false;
  private cascadeLlm = 0;
  private cascadeTts = 0;
  private missingLlmCost = false;
  private trialBackup = false;
  private cascadeStt: number | null = null;
  private cascadeSttProvider: "soniox" | "microsoft" = "soniox";

  useCascade(provider: "soniox" | "microsoft" = "soniox") {
    this.cascade = true;
    this.cascadeSttProvider = provider;
  }

  recordUsage(usage: Record<string, unknown>) {
    if (this.cascade) {
      const cost = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
      if ("cascade_llm_usd" in usage && (typeof usage.cascade_llm_usd !== "number" ||
        !Number.isFinite(usage.cascade_llm_usd) || usage.cascade_llm_usd < 0)) this.missingLlmCost = true;
      if (usage.trial_backup === true) this.trialBackup = true;
      this.cascadeLlm += cost(usage.cascade_llm_usd);
      this.cascadeTts += cost(usage.cascade_tts_usd);
      const stt = usage.cascade_stt_usd;
      if (typeof stt === "number" && Number.isFinite(stt) && stt >= 0) this.cascadeStt = (this.cascadeStt ?? 0) + stt;
      this.inputText += number(usage.cascade_input_tokens);
      this.outputText += number(usage.cascade_output_tokens);
      return;
    }
    const inputText = modality(usage.promptTokensDetails, "TEXT");
    const inputAudio = modality(usage.promptTokensDetails, "AUDIO");
    const outputText = modality(usage.responseTokensDetails, "TEXT");
    const outputAudio = modality(usage.responseTokensDetails, "AUDIO");
    this.inputText += inputText;
    this.inputAudio += Math.max(inputAudio, number(usage.promptTokenCount) - inputText);
    this.outputText += outputText;
    this.outputAudio += Math.max(outputAudio, number(usage.responseTokenCount) - outputText);
    this.thoughts += number(usage.thoughtsTokenCount);
  }

  recordLearning(name: string, args: Record<string, unknown>): boolean {
    if (name === "record_learning_observation") {
      if (!["skill", "result", "correction", "score"].every((key) => key in args) || !Number.isFinite(Number(args.score))) return false;
      this.observations.push({ skill: String(args.skill).slice(0, 40), result: String(args.result).slice(0, 160), correction: String(args.correction).slice(0, 160), score: Math.max(1, Math.min(5, Math.trunc(Number(args.score)))) });
      return true;
    }
    if (name === "record_lesson_summary") {
      if (!["summary_he", "success_he", "next_step_he", "points"].every((key) => key in args) || !Number.isFinite(Number(args.points))) return false;
      this.lessonSummary = { summary_he: String(args.summary_he).trim().slice(0, 500), success_he: String(args.success_he).trim().slice(0, 300), next_step_he: String(args.next_step_he).trim().slice(0, 300), points: Math.max(0, Math.min(100, Math.trunc(Number(args.points)))) };
      return true;
    }
    return false;
  }

  summary(): LessonSummary {
    if (this.lessonSummary) return this.lessonSummary;
    const points = Math.min(100, this.learnerTurns * 5 + this.observations.reduce((n, o) => n + o.score * 2, 0));
    if (this.observations.length) {
      const best = this.observations.reduce((a, b) => a.score >= b.score ? a : b);
      const correction = [...this.observations].reverse().find((o) => o.correction)?.correction ?? "להמשיך לתרגל משפטים קצרים בקול.";
      return { summary_he: `בשיחה תורגלו ${this.observations.length} מיומנויות באנגלית.`, success_he: best.result || "הייתה השתתפות טובה בתרגול.", next_step_he: correction, points };
    }
    return { summary_he: "השיחה הסתיימה לפני שנאסף מספיק מידע לסיכום מלא.", success_he: "עצם הכניסה לתרגול היא התחלה טובה.", next_step_he: "בשיחה הבאה נתחיל ממשפט אנגלי קצר אחד.", points };
  }

  usage(s: Settings): UsageTotals {
    let cost: number;
    let basis: string;
    if (this.cascade) {
      cost = this.cascadeCosts().total;
      basis = "cascade_llm_reported_audio_estimated";
    } else if (this.inputText || this.inputAudio || this.outputText || this.outputAudio || this.thoughts) {
      cost = (this.inputText * s.pricing.inputText + this.inputAudio * s.pricing.inputAudio + (this.outputText + this.thoughts) * s.pricing.outputText + this.outputAudio * s.pricing.outputAudio) / 1_000_000;
      basis = "gemini_usage_metadata";
    } else {
      cost = this.inputAudioBytes / (16000 * 2 * 60) * s.pricing.inputAudioMinute + this.outputAudioBytes / (24000 * 2 * 60) * s.pricing.outputAudioMinute;
      basis = cost ? "audio_duration_estimate" : "none";
    }
    return { input_text_tokens: this.inputText, input_audio_tokens: this.inputAudio, output_text_tokens: this.outputText, output_audio_tokens: this.outputAudio, thoughts_tokens: this.thoughts, estimated_cost_usd: Math.round(cost * 1e8) / 1e8, cost_basis: basis };
  }

  cascadeCosts() {
    const sttEstimated = this.cascadeSttProvider === "soniox" ? this.inputAudioBytes * 0.12 / (32000 * 3600) : 0;
    return { stt_provider: this.cascadeSttProvider, stt_estimated_usd: sttEstimated, stt_reported_usd: this.cascadeStt,
      ...(this.trialBackup ? {trial_backup:true} : {}),
      ...(this.missingLlmCost ? {llm_partial:true} : {}), llm_reported_usd: this.cascadeLlm, tts_estimated_usd: this.cascadeTts,
      total: sttEstimated + (this.cascadeStt ?? 0) + this.cascadeLlm + this.cascadeTts };
  }
}
