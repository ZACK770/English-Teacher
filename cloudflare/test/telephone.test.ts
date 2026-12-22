import { afterEach, expect, it, vi } from "vitest";
import { original8k } from "../src/vad/school";
import { concat, upsample8kTo16k } from "../src/audio";
import { Silero8k } from "../src/vad/silero";
import { TelephoneTurns } from "../src/vad/telephone";

afterEach(() => vi.restoreAllMocks());
const frames = (n: number, level = 0) => new Uint8Array(new Int16Array(320 * n).fill(level).buffer);

function fixture() {
  // Positive samples are voice, negative samples are sustained noise.
  vi.spyOn(Silero8k.prototype, "score").mockImplementation(frame => frame[0] > 0 ? 0.99 : 0.01);
  const clips: Uint8Array[] = [], events: boolean[] = [];
  const turns = new TelephoneTurns(pcm => clips.push(pcm), active => events.push(active));
  return { clips, events, turns };
}

it("keeps 260 ms before and 360 ms after quiet speech across odd packet boundaries", () => {
  const { turns, clips, events } = fixture();
  turns.push(frames(70, 499));
  const word = frames(6, 500);
  turns.push(word.slice(0, 59));
  expect(events).toEqual([]);
  turns.push(word.slice(59));
  turns.push(frames(29));
  expect(clips).toHaveLength(0);
  expect(events).toEqual([true]);
  turns.push(frames(1));
  expect(events).toEqual([true, false]);
  const expected = concat([frames(13, 499), word, frames(18)]);
  expect(clips[0]).toEqual(upsample8kTo16k(original8k(expected)));
});

it("ignores initial connection sounds, clicks and overlong audio, then accepts the next reply", () => {
  const { turns, clips, events } = fixture();
  for (const part of [frames(13, 800), frames(35), frames(5, 700), frames(35), frames(930, 6000), frames(50)]) turns.push(part);
  expect(clips).toHaveLength(0);
  turns.push(concat([frames(7, 1500), frames(30)]));
  expect(clips).toHaveLength(1);
  expect(events).toEqual([true,false,true,false,true,false,true,false]);
});

it("rescues speech at four seconds over continuous noise without a duplicate on quiet", () => {
  const { turns, clips } = fixture();
  turns.push(concat([frames(80, -950), frames(16, 7000), frames(103, -950)]));
  expect(clips).toHaveLength(0);
  turns.push(frames(1, -950));
  expect(clips).toHaveLength(1);
  expect(clips[0].length).toBe(1024 * (10 + 10 + 6));
  turns.push(frames(40));
  expect(clips).toHaveLength(1);
});
