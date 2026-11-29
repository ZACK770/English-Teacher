import { b64decode } from "./audio";
import { phoneNotices } from "./phone-notice-data";

export type PhoneNotice = keyof typeof phoneNotices;

export function noticePcm(notice: PhoneNotice) {
  return b64decode(phoneNotices[notice].pcm);
}

export function noticeFile(notice: PhoneNotice, publicBaseUrl: string) {
  const { filename } = phoneNotices[notice];
  return { fileLink: `${publicBaseUrl.replace(/\/$/, "")}/brand/phone/${filename}`, fileName: filename.slice(0, -4) };
}
