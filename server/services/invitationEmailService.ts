import { getFrontendBaseUrl } from './passwordResetEmailService.ts';

export class InvitationEmailConfigurationError extends Error {
  readonly stage = 'configuration';

  constructor(message: string) {
    super(message);
    this.name = 'InvitationEmailConfigurationError';
  }
}

export class InvitationEmailDeliveryError extends Error {
  readonly stage: string;

  constructor(message: string, stage = 'request') {
    super(message);
    this.name = 'InvitationEmailDeliveryError';
    this.stage = stage;
  }
}

interface InvitationEmailConfig {
  apiKey: string;
  from: string;
  publicAppUrl: string;
}

export function getInvitationEmailConfig(): InvitationEmailConfig | null {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.EMAIL_FROM || '').trim();
  if (!apiKey || !from || /[\\r\\n]/.test(from)) return null;
  return { apiKey, from, publicAppUrl: getFrontendBaseUrl() };
}

export function isInvitationEmailConfigured(): boolean {
  return getInvitationEmailConfig() !== null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] || character);
}

export async function sendOfficeAdminInvitationEmail(params: {
  toEmail: string;
  recipientName: string;
  rawResetToken: string;
  expiresInMinutes: number;
}): Promise<void> {
  const config = getInvitationEmailConfig();
  if (!config) {
    throw new InvitationEmailConfigurationError(
      'HTTPS invitation email delivery is not configured.'
    );
  }

  const toEmail = params.toEmail.trim().toLowerCase();
  const recipientName = params.recipientName.trim() || 'Office Admin';
  const resetUrl = `${config.publicAppUrl}/reset-password?token=${encodeURIComponent(params.rawResetToken)}`;
  const safeName = escapeHtml(recipientName);
  const safeUrl = escapeHtml(resetUrl);
  const text = [
    `Assalam-o-Alaikum ${recipientName},`,
    '',
    'A Super Administrator has invited you to the Shawan School & College Office Admin portal.',
    `Use this single-use password setup link within ${params.expiresInMinutes} minutes:`,
    '',
    resetUrl,
    '',
    'If you did not expect this invitation, you can ignore this email.',
    '',
    'Shawan School & College — Paharpur, Dera Ismail Khan',
  ].join('\\n');
  const html = [
    '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#171717;line-height:1.5">',
    '<h2 style="color:#064e3b">Shawan School &amp; College</h2>',
    `<p>Assalam-o-Alaikum <strong>${safeName}</strong>,</p>`,
    '<p>A Super Administrator has invited you to the Shawan School &amp; College Office Admin portal.</p>',
    `<p>This single-use password setup link expires in <strong>${params.expiresInMinutes} minutes</strong>:</p>`,
    `<p><a href="${safeUrl}" style="background:#064e3b;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">Set Office Admin Password</a></p>`,
    '<p style="font-size:12px;color:#525252">If you did not expect this invitation, you can ignore this email.</p>',
    '</div>',
  ].join('');

  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.from,
        to: [toEmail],
        subject: 'Office Admin Invitation - Shawan School & College',
        text,
        html,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    throw new InvitationEmailDeliveryError(
      name === 'TimeoutError' || name === 'AbortError'
        ? 'HTTPS email provider request timed out.'
        : 'Unable to connect to HTTPS email provider.',
      'request'
    );
  }

  if (!response.ok) {
    throw new InvitationEmailDeliveryError(
      `HTTPS email provider returned HTTP ${response.status}.`,
      'provider_response'
    );
  }

  try {
    const result: unknown = await response.json();
    if (
      typeof result !== 'object' ||
      result === null ||
      !('id' in result) ||
      typeof result.id !== 'string' ||
      !result.id.trim()
    ) {
      throw new InvitationEmailDeliveryError(
        'HTTPS email provider did not confirm message acceptance.',
        'provider_response'
      );
    }
  } catch (error: unknown) {
    if (error instanceof InvitationEmailDeliveryError) throw error;
    throw new InvitationEmailDeliveryError(
      'HTTPS email provider returned an unreadable response.',
      'provider_response'
    );
  }
}
