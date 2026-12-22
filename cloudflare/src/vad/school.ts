import { upsample8kTo16k } from "../audio";
import { Silero8k } from "./silero";
import { SpeechRescue } from "./turns";

// Unlike navigation, even "yes", "no" or "thank you" may be the whole exercise.
export function hesitationOnly(raw: string): boolean {
  const text = raw.normalize("NFKC").replace(/[\u0591-\u05c7]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return /^(?:(?:אהמ+|א+מ+|אה+|המ+|ממ+|uh+|um+|hm+|mmm+)(?: |$))+$/i.test(text);
}

// upsample8kTo16k puts the original telephone sample second in each pair.
function original8k(pcm: Uint8Array) {
  const out = new Uint8Array(Math.floor(pcm.length/4)*2);
  for (let i=0; i<out.length; i+=2) {
    out[i] = pcm[i*2+2];
    out[i+1] = pcm[i*2+3];
  }
  return out;
}

export class SchoolVad {
  private model = new Silero8k();
  private block = new Int16Array(256);
  private used = 0;
  private score = 0;
  private rescue?: SpeechRescue;

  // Soniox controls its own endpoints. Do not buffer its audio for rescue.
  playbackSpeech(pcm: Uint8Array): boolean {
    const audio = new Int16Array(original8k(pcm).buffer);
    let peak = -1;
    for (let i=0; i<audio.length; i++) {
      this.block[this.used++] = audio[i];
      if (this.used === this.block.length) {
        this.used = 0;
        this.score = this.model.score(this.block);
        peak = Math.max(peak,this.score);
      }
    }
    return (peak < 0 ? this.score : peak) >= 0.5;
  }

  bufferedSpeech(pcm: Uint8Array, bufferedBytes: number, submit: (pcm: Uint8Array) => void) {
    if (!this.rescue) {
      // Soniox failover replays the rolling backup. Restart recurrent state.
      this.model = new Silero8k();
      this.score = 0;
      this.rescue = new SpeechRescue(audio => submit(upsample8kTo16k(audio)), undefined, {
        score: frame => this.score = this.model.score(frame),
      });
    }
    this.rescue.push(original8k(pcm), Math.floor(bufferedBytes/640));
    return this.score >= 0.5;
  }

  end() { return this.rescue?.end() ?? false; }
}
