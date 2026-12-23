import { Silero8k } from "./silero";
// School playback continues during overlap. Short gaps between syllables
// count towards the span, but a pause between utterances resets it.
const playback = {energyThreshold:500, minSoundMs:3000, resumeSilenceMs:320};
export const navigationTuning = (_buffered:boolean) => ({...playback});
export const navigationEndpointMs = 600;

// Unlike navigation, even "yes", "no" or "thank you" may be the whole exercise.
export function hesitationOnly(raw: string): boolean {
  const text = raw.normalize("NFKC").replace(/[\u0591-\u05c7]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return /^(?:(?:אהמ+|א+מ+|אה+|המ+|ממ+|uh+|um+|hm+|mmm+)(?: |$))+$/i.test(text);
}

// upsample8kTo16k puts the original telephone sample second in each pair.
export function original8k(pcm: Uint8Array) {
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
  private span = 0;
  private quiet = 0;
  private voiced = 0;
  private prefix = "";

  resetOverlap() {
    this.span = this.quiet = this.voiced = this.used = this.score = 0;
    this.prefix = "";
  }

  // Keep finalized pieces if STT splits one continuous utterance. Never
  // concatenate an aside with an unrelated command after a quiet interval.
  retain(text: string) {
    if (this.span) this.prefix = (this.prefix + text + " ").slice(-2000);
  }

  takePrefix() {
    const prefix = this.prefix;
    this.prefix = "";
    return prefix;
  }

  // Work in original 8 kHz sample counts, independent of network batching.
  // Reject sparse clicks and require actual speech at the crossing.
  sustained(pcm: Uint8Array): boolean {
    const audio = new Int16Array(original8k(pcm).buffer);
    const minimum = 8 * playback.minSoundMs;
    let active = this.span > 0 && !this.quiet;
    for (const sample of audio) {
      this.block[this.used++] = sample;
      if (this.used < this.block.length) continue;
      this.used = 0;
      this.score = this.model.score(this.block);
      let energy = 0;
      for (const value of this.block) energy += value * value;
      active = this.score >= 0.5 && energy >= this.block.length * playback.energyThreshold ** 2;
      if (active) {
        this.quiet = 0;
        this.voiced += this.block.length;
      } else if ((this.quiet += this.block.length) >= playback.resumeSilenceMs * 8) {
        this.resetOverlap();
      }
      if (this.voiced) this.span += this.block.length;
      if (active && this.span >= minimum && 2 * this.voiced >= this.span) return true;
    }
    // Three seconds falls inside a 32 ms block. Include its samples when
    // the preceding complete block was voiced.
    if (!active || this.span + this.used < minimum || 2 * this.voiced < this.span) return false;
    let energy = 0;
    for (let i=0; i<this.used; i++) energy += this.block[i] * this.block[i];
    return energy >= this.used * playback.energyThreshold ** 2;
  }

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

}
