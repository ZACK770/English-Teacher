import recordings from "./pilot-assets/piper-joe.pcm";
import offsets from "./pilot-assets/piper-joe.json";
import type { PiperWaiter } from "./restaurant-roleplay";

const phrases = new Map(Object.entries(offsets));

export const piperJoeForPilot: PiperWaiter = {
  provider: "piper",
  async synthesize(text, signal) {
    signal.throwIfAborted();
    const clip = phrases.get(text);
    if (!clip) throw Error("restaurant_voice_unavailable");
    const [byteOffset, byteLength] = clip;
    if (!byteLength || byteLength % 2 || byteOffset % 2 || byteOffset + byteLength > recordings.byteLength) {
      throw Error("restaurant_voice_unavailable");
    }

    // These are telephone-band PCM16 recordings. Cascade expects PCM16
    // at 24 kHz and the phone output averages each group of three samples.
    const narrowband = new DataView(recordings, byteOffset, byteLength);
    const cascade = new Uint8Array(byteLength * 3);
    for (let index = 0; index < byteLength; index += 2) {
      const value = narrowband.getUint16(index, true);
      for (let copy = 0; copy < 3; copy++) {
        const offset = 3 * index + 2 * copy;
        cascade[offset] = value & 0xff;
        cascade[offset + 1] = value >> 8;
      }
    }
    return cascade;
  },
};
