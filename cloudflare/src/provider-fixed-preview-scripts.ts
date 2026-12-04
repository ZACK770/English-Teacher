// Static official Technoline system messages verified by catalog readback 2026-12-04.
// Rendering creates review assets only; this map neither assigns provider slots nor alters payment behavior.
// Dynamic provider amount/decline detail and live teacher speech are out of scope.
export const providerFixedPreviewScripts = {
  "vendor-s3000": "הנכם מועברים לביצוע תשלום על סך", // S3000
  "vendor-s3003": "נא הקישו את מספר כרטיס האשראי, וסולמית לסיום", // S3003
  "vendor-s3004": "נא הקישו את תוקף האשראי בארבע ספרות", // S3004
  "vendor-s3005": "התוקף שהוקש אינו תקין", // S3005
  "vendor-s3006": "נא הקישו את ספרות הביטחון אשר בגב הכרטיס", // S3006
  "vendor-s3007": "נא הקישו מספר תעודת זהות וסולמית לסיום", // S3007
  "vendor-s3008": "נא ביחרו מספר תשלומים", // S3008
  "vendor-s3009": "ניתן לבחור עד", // S3009
  "vendor-s3010": "תשלומים", // S3010
  "vendor-s3011": "העסקה נכשלה", // S3011
  "vendor-s3012": "הודעת השגיאה שהתקבלה", // S3012
  "vendor-s3015": "לשמיעה חוזרת הקישו 1, ליציאה הקישו 2", // S3015
  "vendor-s5001": "ההודעה נשמרה בהצלחה", // S5001
  "vendor-s5002": "נא הקליטו את הודעתכם לאחר הצליל, ובסיום הקישו סולמית", // S5002
  "vendor-s5008": "ההקלטה נשמרה בהצלחה", // S5008
  "vendor-ext-deny": "אינך מורשה להיכנס לשלוחה זו", // EXT_DENY
  "vendor-ext-deny-list": "מספר זה אינו מורשה להיכנס לשלוחה זו", // EXT_DENY_LIST
  "vendor-s1001": "שגיאה בביצוע הפעולה", // S1001
  "vendor-s1005": "נא להקיש מספר תקין", // S1005
  "worker-quota-unknown": "לא ניתן לאמת כרגע את מצב הגישה. לתמיכה הקישו ארבע. לתפריט הראשי הקישו אפס.", // WORKER_QUOTA_UNKNOWN
  "worker-fault": "מצטערים, אירעה תקלה טכנית. אנא נסו שוב מאוחר יותר.", // fixed WSS
  "worker-overload": "הקו עמוס כרגע. אנא נסו שוב בעוד זמן קצר.", // fixed WSS
  "worker-ended": "השיחה הסתיימה. תודה ולהתראות.", // fixed WSS
  "worker-renew": "כדי להמשיך ללמוד, אפשר לחדש את המנוי.", // fixed WSS
} as const;
