import 'dotenv/config';

export type SmsSendResult = {
  success: boolean;
  provider: string;
  messageId?: string;
  error?: string;
};

function getProvider() {
  return (process.env.SMS_PROVIDER || 'none').trim().toLowerCase();
}

function normalizePhone(phone: string) {
  const raw = String(phone || '').trim().replace(/[\s()-]/g, '');
  if (raw.startsWith('03') && raw.length === 11) return `+92${raw.slice(1)}`;
  if (raw.startsWith('92') && raw.length >= 11) return `+${raw}`;
  if (raw.startsWith('+92')) return raw;
  return raw;
}

export function getSmsConfigStatus() {
  const provider = getProvider();
  if (provider === 'twilio') {
    const configured = Boolean(
      process.env.TWILIO_ACCOUNT_SID &&
      process.env.TWILIO_AUTH_TOKEN &&
      process.env.TWILIO_FROM_NUMBER
    );
    return { provider, configured };
  }
  return { provider, configured: false };
}

export async function sendSms(to: string, body: string): Promise<SmsSendResult> {
  const { provider, configured } = getSmsConfigStatus();
  if (!configured) {
    return {
      success: false,
      provider,
      error: 'SMS provider is not configured. Set SMS_PROVIDER and the provider credentials in backend/.env.',
    };
  }

  const recipient = normalizePhone(to);
  if (!recipient) return { success: false, provider, error: 'Recipient phone number is empty.' };
  if (!body.trim()) return { success: false, provider, error: 'SMS message is empty.' };

  if (provider === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID!;
    const token = process.env.TWILIO_AUTH_TOKEN!;
    const from = process.env.TWILIO_FROM_NUMBER!;
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const params = new URLSearchParams({ To: recipient, From: from, Body: body });

    try {
      const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      const data: { message?: unknown; sid?: unknown } = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          success: false,
          provider,
          error: typeof data?.message === 'string' ? data.message : `Twilio request failed with HTTP ${response.status}.`,
        };
      }

      return { success: true, provider, messageId: typeof data.sid === 'string' ? data.sid : undefined };
    } catch (error: any) {
      return { success: false, provider, error: error?.message || 'Unable to connect to Twilio.' };
    }
  }

  return { success: false, provider, error: `Unsupported SMS provider: ${provider}` };
}
