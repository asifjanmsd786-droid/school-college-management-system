export class EmailConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailConfigurationError';
  }
}

export class EmailDeliveryError extends Error {
  readonly stage?: string;

  constructor(message: string, stage?: string) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.stage = stage;
  }
}

export { EmailConfigurationError as SmtpConfigurationError, EmailDeliveryError as SmtpDeliveryError };

interface ResendConfig {
  apiKey: string;
  from: string;
  publicAppUrl: string;
  sandboxRecipient?: string;
}

interface AppsScriptConfig {
  endpointUrl: string;
  secret: string;
  publicAppUrl: string;
}

type EmailConfig = ResendConfig | AppsScriptConfig;

export function getFrontendBaseUrl(): string {
  const explicitFrontend = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  if (explicitFrontend) return explicitFrontend;
  const appPublicUrl = String(process.env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (appPublicUrl) return appPublicUrl;
  const firstCorsOrigin = String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map(value => value.trim().replace(/\/+$/, ''))
    .find(value => Boolean(value) && value !== '*');
  if (firstCorsOrigin) return firstCorsOrigin;
  const port = process.env.PORT ? Number(process.env.PORT) : 3000;
  return 'http://localhost:' + port;
}

function getResendConfig(): ResendConfig | null {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.RESEND_FROM || '').trim();
  if (!apiKey || !from || /[\r\n]/.test(from)) return null;
  const usesResendSandbox = /onboarding@resend\.dev/i.test(from);
  const sandboxRecipient = String(process.env.RESEND_TEST_RECIPIENT || '').trim().toLowerCase();
  if (usesResendSandbox && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sandboxRecipient)) return null;
  return {
    apiKey,
    from,
    publicAppUrl: getFrontendBaseUrl(),
    ...(usesResendSandbox ? { sandboxRecipient } : {}),
  };
}

function getEmailConfig(): EmailConfig | null {
  const endpointUrl = String(process.env.GMAIL_APPS_SCRIPT_URL || '').trim();
  const secret = String(process.env.GMAIL_APPS_SCRIPT_SECRET || '').trim();

  if (endpointUrl || secret) {
    try {
      const parsed = new URL(endpointUrl);
      if (
        parsed.protocol !== 'https:' ||
        parsed.hostname !== 'script.google.com' ||
        !parsed.pathname.startsWith('/macros/s/') ||
        !parsed.pathname.endsWith('/exec') ||
        secret.length < 32 ||
        secret.includes(String.fromCharCode(13)) ||
        secret.includes(String.fromCharCode(10))
      ) {
        // An incomplete or invalid optional relay must not disable a valid Resend
        // configuration. Runtime delivery failures do not trigger fallback because
        // retrying another provider could send duplicate messages.
        return getResendConfig();
      }
    } catch {
      return getResendConfig();
    }
    return { endpointUrl, secret, publicAppUrl: getFrontendBaseUrl() };
  }
  return getResendConfig();
}

export function isEmailConfigured(): boolean {
  return getEmailConfig() !== null;
}

export const isSmtpConfigured = isEmailConfigured;

function escapeHtml(value: string): string {
  return String(value || '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] || character);
}

function cleanText(value: string, fallback = ''): string {
  return String(value || fallback).replace(/[\r\n]+/g, ' ').trim();
}

async function sendResendEmail(
  config: ResendConfig,
  message: { toEmail: string; subject: string; text: string; html: string }
): Promise<void> {
  if (config.sandboxRecipient && message.toEmail.trim().toLowerCase() !== config.sandboxRecipient) {
    throw new EmailDeliveryError('Resend sandbox sender is restricted to the configured test recipient', 'recipient_guard');
  }

  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.from,
        to: [message.toEmail],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch (error: unknown) {
    const reason = error instanceof Error && error.name === 'TimeoutError'
      ? 'Email provider request timed out'
      : 'Unable to reach email provider over HTTPS';
    throw new EmailDeliveryError(reason, 'provider_request');
  }

  if (!response.ok) {
    throw new EmailDeliveryError('Email provider rejected the message (HTTP ' + response.status + ')', 'provider_response');
  }
}

async function sendAppsScriptEmail(
  config: AppsScriptConfig,
  message: { toEmail: string; subject: string; text: string; html: string }
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(config.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: config.secret,
        to: message.toEmail,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error: unknown) {
    const reason = error instanceof Error && error.name === 'TimeoutError'
      ? 'Email relay request timed out'
      : 'Unable to reach the Google email relay over HTTPS';
    throw new EmailDeliveryError(reason, 'provider_request');
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new EmailDeliveryError('Email relay returned an unreadable response', 'provider_response');
  }

  const accepted = typeof result === 'object' && result !== null &&
    Reflect.get(result, 'ok') === true;
  if (!response.ok || !accepted) {
    throw new EmailDeliveryError('Google email relay rejected the message', 'provider_response');
  }
}

async function sendEmail(
  config: EmailConfig,
  message: { toEmail: string; subject: string; text: string; html: string }
): Promise<void> {
  if ('endpointUrl' in config) {
    await sendAppsScriptEmail(config, message);
    return;
  }
  await sendResendEmail(config, message);
}

export interface OpenEmailTransport {
  publicAppUrl: string;
  sendPasswordResetMail: (params: {
    toEmail: string;
    recipientName: string;
    rawResetToken: string;
    expiresInMinutes: number;
  }) => Promise<void>;
  sendInquiryReplyMail: (params: {
    toEmail: string;
    recipientName: string;
    referenceNo: string;
    subject: string;
    replyMessage: string;
  }) => Promise<void>;
  close: () => Promise<void>;
}

export async function openAuthenticatedEmailTransport(): Promise<OpenEmailTransport> {
  const config = getEmailConfig();
  if (!config) {
    throw new EmailConfigurationError(
      'Email delivery is not configured. Set GMAIL_APPS_SCRIPT_URL and GMAIL_APPS_SCRIPT_SECRET, or RESEND_API_KEY and RESEND_FROM.'
    );
  }

  return {
    publicAppUrl: config.publicAppUrl,
    async sendPasswordResetMail({ toEmail, recipientName, rawResetToken, expiresInMinutes }) {
      const safeName = cleanText(recipientName, 'Portal User');
      const resetUrl = config.publicAppUrl + '/reset-password?token=' + encodeURIComponent(rawResetToken);
      const text = [
        'Assalam-o-Alaikum ' + safeName + ',',
        '',
        'We received a request to reset the password for your Shawan School & College portal account.',
        'Use this secure single-use link within ' + expiresInMinutes + ' minutes:',
        resetUrl,
        '',
        'If you did not request this password reset, you can safely ignore this email.',
        '',
        'Shawan School & College — Paharpur, Dera Ismail Khan',
      ].join('\n');
      const html = [
        '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#171717;line-height:1.5">',
        '<h2 style="color:#064e3b">Shawan School &amp; College</h2>',
        '<p>Assalam-o-Alaikum <strong>' + escapeHtml(safeName) + '</strong>,</p>',
        '<p>We received a request to reset the password for your institutional portal account.</p>',
        '<p>This single-use reset link expires in <strong>' + expiresInMinutes + ' minutes</strong>:</p>',
        '<p><a href="' + escapeHtml(resetUrl) + '" style="background:#064e3b;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Reset Portal Password</a></p>',
        '<p style="font-size:12px;color:#525252">If you did not request a password reset, please ignore this message.</p>',
        '</div>',
      ].join('');
      await sendEmail(config, {
        toEmail: cleanText(toEmail),
        subject: 'Password Reset Request - Shawan School & College',
        text,
        html,
      });
    },
    async sendInquiryReplyMail({ toEmail, recipientName, referenceNo, subject, replyMessage }) {
      const safeName = cleanText(recipientName, 'Respected Parent / Guardian');
      const safeSubject = cleanText(subject, 'Inquiry');
      const safeRef = cleanText(referenceNo, 'INQ');
      const safeReply = String(replyMessage || '').trim();
      const text = [
        'Assalam-o-Alaikum ' + safeName + ',',
        '',
        'Thank you for contacting Shawan School & College. Regarding your inquiry [' + safeRef + ': "' + safeSubject + '"]:',
        '',
        safeReply,
        '',
        'Office of Administration & Student Affairs',
        'Shawan School & College — Paharpur, Dera Ismail Khan',
        config.publicAppUrl,
      ].join('\n');
      const html = [
        '<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#171717;line-height:1.6">',
        '<h2 style="color:#064e3b">Shawan School &amp; College</h2>',
        '<p>Assalam-o-Alaikum <strong>' + escapeHtml(safeName) + '</strong>,</p>',
        '<p>Regarding your inquiry <strong>[' + escapeHtml(safeRef) + ']</strong> about <em>"' + escapeHtml(safeSubject) + '"</em>:</p>',
        '<div style="background:#f9fafb;border-left:4px solid #064e3b;padding:14px 18px;white-space:pre-wrap">' + escapeHtml(safeReply) + '</div>',
        '<p><a href="' + escapeHtml(config.publicAppUrl) + '">Institutional Portal</a></p>',
        '<p>Office of Administration &amp; Student Affairs</p>',
        '</div>',
      ].join('');
      await sendEmail(config, {
        toEmail: cleanText(toEmail),
        subject: 'Re: [' + safeRef + '] ' + safeSubject + ' - Shawan School & College',
        text,
        html,
      });
    },
    async close() {
      // HTTPS requests are one-shot; there is no persistent SMTP socket to close.
    },
  };
}

export const openAuthenticatedSmtpTransport = openAuthenticatedEmailTransport;
