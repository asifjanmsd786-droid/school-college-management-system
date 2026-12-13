export type InquiryIntent =
  | 'attendance_inquiry'
  | 'fee_inquiry'
  | 'admission_inquiry'
  | 'record_verification'
  | 'general_inquiry';

export interface InquiryIntentResult {
  intent: InquiryIntent;
  isFeeInquiry: boolean;
}

/**
 * Identify the requested information from both subject and message.
 * Attendance intent takes priority when a generic/legacy fee subject is paired
 * with an explicit attendance request in the message body.
 */
export function detectInquiryIntent(subject: string, message: string): InquiryIntentResult {
  const combined = `${subject || ''} ${message || ''}`.toLowerCase();

  const attendanceRegex = /\\b(attendance|attandance|attendence|attendances|absent|absence|present|late arrival|attendance record|attendance report|leave record)\\b/i;
  const feeRegex = /\\b(fee|fees|dues|tuition|challan|voucher|balance|concession|discount|scholarship|payable|pending fee|monthly fee|charges|unpaid)\\b/i;
  const admissionRegex = /\\b(admission|admissions|apply|eligibility|enrollment|prospectus|form submission|entry test|criteria)\\b/i;
  const recordRegex = /\\b(verification|verify|certificate|character|leaving|transcript|dmc|result card|marksheet)\\b/i;

  if (attendanceRegex.test(combined)) {
    return { intent: 'attendance_inquiry', isFeeInquiry: false };
  }
  if (feeRegex.test(combined)) {
    return { intent: 'fee_inquiry', isFeeInquiry: true };
  }
  if (admissionRegex.test(combined)) {
    return { intent: 'admission_inquiry', isFeeInquiry: false };
  }
  if (recordRegex.test(combined)) {
    return { intent: 'record_verification', isFeeInquiry: false };
  }
  return { intent: 'general_inquiry', isFeeInquiry: false };
}
