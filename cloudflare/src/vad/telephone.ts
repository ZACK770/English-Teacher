import { concat, FRAME_BYTES, meanSquare, upsample8kTo16k } from "../audio";
import { original8k } from "./school";
import { SpeechRescue } from "./turns";

// Navigation MAI TelephoneTurns (84d1eda), with the school's 16 kHz I/O.
// Frame before decimation so a packet boundary cannot split a sample pair.
const INPUT_BYTES = 2 * FRAME_BYTES; // 20 ms of 16 kHz PCM16

export class TelephoneTurns {
  private frames: Uint8Array[] = [];
  private partial = new Uint8Array();
  private voiced = 0;
  private quiet = 0;
  private received = 0;
  private overlong = false;
  private rescue = new SpeechRescue(clip => this.submit(upsample8kTo16k(clip)));

  constructor(private submit: (pcm: Uint8Array) => void, private activity: (active: boolean) => void) {}

  push(pcm16k: Uint8Array) {
    const bytes = this.partial.length ? concat([this.partial, pcm16k]) : pcm16k;
    let i = 0;
    for (; i + INPUT_BYTES <= bytes.length; i += INPUT_BYTES) {
      const frame = original8k(bytes.subarray(i, i + INPUT_BYTES));
      this.received++;
      if (meanSquare(frame) >= 500 ** 2) {
        if (!this.voiced) this.activity(true);
        this.voiced++;
        this.quiet = 0;
      } else this.quiet++;
      if (!this.overlong) this.frames.push(frame);
      this.rescue.push(frame, this.frames.length);
      if (!this.voiced) {
        if (this.frames.length > 13) this.frames.shift();
        continue;
      }
      if (this.frames.length > 900) this.overlong = true;
      if (this.quiet < 30) continue;
      this.activity(false);
      const recovered = this.rescue.end();
      if (!recovered && !this.overlong && this.voiced >= 6 && this.received > 50)
        this.submit(upsample8kTo16k(concat(this.frames.slice(0, -12))));
      this.frames = this.overlong ? [] : this.frames.slice(-12);
      this.voiced = this.quiet = 0;
      this.overlong = false;
    }
    this.partial = bytes.slice(i);
  }
}
