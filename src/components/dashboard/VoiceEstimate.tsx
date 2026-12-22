export type VoiceEstimateValue = 'male' | 'female' | null;
export const estimateText = (value?: VoiceEstimateValue) =>
  value === 'female' ? 'אישה' : value === 'male' ? 'גבר' : 'לא ידוע';

export function VoiceEstimate({ value }: { value?: VoiceEstimateValue }) {
  return <small className="sc-voice-estimate" title="ההערכה האוטומטית האחרונה בכרטיס הלקוח. ייתכן שמקורה בשיחה אחרת">
    הערכת מגדר לפי קול · {estimateText(value)}
  </small>;
}
