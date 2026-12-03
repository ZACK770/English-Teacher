import review from "../../docs/phone-menu-audio-review-20261203.json";

export function menuRecording(slug: keyof typeof review, origin: string) {
  const { file } = review[slug];
  return { fileLink: origin + "/brand/phone/" + file, fileName: file.slice(0, -4) };
}
