import { getFrontendBaseUrl } from './passwordResetEmailService.ts';

export class ResendConfigurationError extends Error {
  constructor(message: string) { super(message); this.name = 'ResendConfigurationError'; }
}
export class ResendDeliveryError extends Error {
  constructor(message: string) { super(message); this.name = 'ResendDeliveryError'; }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>\"']/g, character => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '\"': return '&quot;';
      case "'": return '&#39;';
      default: return character;
    }
  });
}

export function isOfficeAdminEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim());
}

export async function sendOfficeAdminInvitationEmail(params: { toEmail: string; recipientName: string; rawResetToken: string; expiresInMinutes: number }): Promise<void> {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.RESEND_FROM_EMAIL || '').trim();
  if (!apiKey || !from) throw new ResendConfigurationError('Missing Resend configuration');
  const url = getFrontendBaseUrl() + '/reset-password?token=' + encodeURIComponent(params.rawResetToken);
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to: [params.toEmail], subject: 'Office Admin Invitation - Shawan School & College',
      text: 'Assalam-o-Alaikum ' + params.recipientName + '. Create your password within ' + params.expiresInMinutes + ' minutes: ' + url,
      html: '<p>Assalam-o-Alaikum ' + params.recipientName.replace(/[<>\r\n]/g, '') + '</p><p>Create your Office Admin password:</p><p><a href="' + url + '">Create password</a></p><p>Link expires in ' + params.expiresInMinutes + ' minutes.</p>'
    }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 160);
    throw new ResendDeliveryError('Resend API HTTP ' + response.status + ': ' + detail);
  }
}