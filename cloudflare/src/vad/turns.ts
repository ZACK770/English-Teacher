import { concat } from "../audio";
import { Silero8k } from "./silero";

// Audio sample counts, independent of websocket packet size and scheduling.
const BLOCK = 256, BYTES = 2 * BLOCK; // 32 ms, mono PCM16 at 8 kHz
const PRE = 10, TAIL = 6, MIN_VOICE = 4;
const LIMIT = Math.floor(18000 / 32);

export type Rejection = "continuous" | "background";
export interface Detector { score(samples: Int16Array): number }

export class SpeechRescue {
  private pending = new Uint8Array(BYTES);
  private used = 0;
  private blocks: Uint8Array[] = [];
  private quietLevels: number[] = [];
  private elapsed = 0;
  private quiet = 0;
  private voiced = 0;
  private peakScore = 0;
  private levels: number[] = [];
  private recentLevel = 0;
  private continuous = false;
  private recovered = false;
  private candidate?: Uint8Array;

  constructor(private submit: (pcm: Uint8Array) => void,
    private reject?: (reason: Rejection) => void,
    private detector: Detector = new Silero8k()) {}

  // One 20 ms frame at a time. Ordinary RMS endpoints always win until
  // a complete utterance has been trapped on a noisy line for four seconds.
  push(data: Uint8Array, bufferedFrames: number) {
    for (let off=0; off<data.length;) {
      const count = Math.min(data.length-off, BYTES-this.used);
      this.pending.set(data.subarray(off,off+count),this.used);
      this.used += count;
      off += count;
      if (this.used === BYTES) {
        const block = this.pending;
        this.pending = new Uint8Array(BYTES);
        this.used = 0;
        this.process(block);
      }
    }
    if (this.candidate && (this.recovered || bufferedFrames >= 200)) {
      this.recovered = true;
      this.submit(this.candidate);
      this.candidate = undefined;
    }
  }

  // The line actually got quiet. Suppress duplicates of recovered audio.
  end(): boolean {
    const rescued = this.recovered;
    // Extra fragments at return to quiet have a shorter non-speech
    // window. Require strong voice evidence to avoid sending radio tails.
    if (rescued && this.peakScore >= 0.98 && this.quiet >= TAIL) this.finish();
    if (rescued && this.candidate) this.submit(this.candidate);
    this.reset();
    this.candidate = undefined;
    this.recovered = false;
    return rescued;
  }

  private process(block: Uint8Array) {
    const samples = new Int16Array(block.buffer);
    const score = this.detector.score(samples);
    let energy = 0;
    for (let i=0; i<BLOCK; i++) energy += samples[i]*samples[i];
    const level = Math.sqrt(energy/BLOCK);
    this.elapsed++;
    this.recentLevel *= 0.9996; // Decay across speakers or gain changes.
    const speech = score >= 0.5;
    if (speech) {
      if (this.voiced >= MIN_VOICE - 1) this.candidate = undefined;
      this.voiced++;
      this.peakScore = Math.max(score, this.peakScore);
      if (!this.continuous) this.levels.push(level);
    }
    if (!this.voiced) {
      this.quietLevels.push(level);
      if (this.quietLevels.length > 78) this.quietLevels.shift();
    }
    this.quiet = speech ? 0 : this.quiet+1;
    this.blocks.push(block);
    if (!this.voiced || this.continuous) {
      if (this.blocks.length > PRE) this.blocks.shift();
      if (!this.continuous) return;
    }

    // Uninterrupted speech exceeding the cap is never split mid-command.
    if (!this.continuous && this.blocks.length > LIMIT) {
      this.continuous = true;
      this.blocks = this.blocks.slice(-PRE);
      this.reject?.("continuous");
    }
    // Leave 1.6 seconds for a city or the next part of a spelled name.
    if (this.quiet >= 50) this.finish();
  }

  private finish() {
    if (!this.continuous && this.voiced >= MIN_VOICE && this.elapsed > 31) {
      const sorted = this.levels.sort((a,b)=>a-b);
      const foreground = sorted[Math.floor(sorted.length*0.75)];
      const floor = [...this.quietLevels].sort((a,b)=>a-b);
      const noise = floor[Math.floor(floor.length/2)] ?? 0;
      // Relative volume can screen out a distant radio. It cannot identify the driver.
      const threshold = Math.max(180, Math.min(4500, 3.8*noise), 0.35*this.recentLevel);
      if (this.peakScore >= 0.80 && foreground >= threshold) {
        this.recentLevel = Math.max(this.recentLevel, foreground);
        this.candidate = concat(this.blocks.slice(0, this.blocks.length-this.quiet+TAIL));
      } else this.reject?.("background");
    }
    this.reset();
  }

  private reset() {
    this.blocks = this.blocks.slice(-PRE);
    this.voiced = this.quiet = this.peakScore = 0;
    this.levels = [];
    this.continuous = false;
  }
}
