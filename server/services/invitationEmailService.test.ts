import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getInvitationEmailConfig,
  isInvitationEmailConfigured,
  sendOfficeAdminInvitationEmail,
} from './invitationEmailService.ts';

const originalApiKey = process.env.RESEND_API_KEY;
const originalFrom = process.env.EMAIL_FROM;
const originalFrontend = process.env.FRONTEND_URL;
const originalFetch = globalThis.fetch;

test.afterEach(() => {
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
  if (originalFrom === undefined) delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM = originalFrom;
  if (originalFrontend === undefined) delete process.env.FRONTEND_URL;
  else process.env.FRONTEND_URL = originalFrontend;
  globalThis.fetch = originalFetch;
});

test('HTTPS invitation delivery requires a server-side API key and sender', () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  assert.equal(getInvitationEmailConfig(), null);
  assert.equal(isInvitationEmailConfigured(), false);
});

test('HTTPS invitation delivery sends a single-use setup link without exposing provider credentials', async () => {
  process.env.RESEND_API_KEY = 'test-server-key';
  process.env.EMAIL_FROM = 'Shawan School <verified@example.test>';
  process.env.FRONTEND_URL = 'https://school.example.test';
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(JSON.stringify({ id: 'email_test_123' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  await sendOfficeAdminInvitationEmail({
    toEmail: 'Staff@Example.test',
    recipientName: '<Office Admin>',
    rawResetToken: 'a'.repeat(64),
    expiresInMinutes: 15,
  });

  assert.equal(capturedUrl, 'https://api.resend.com/emails');
  assert.equal(capturedInit?.method, 'POST');
  const headers = capturedInit?.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer test-server-key');
  const body = JSON.parse(String(capturedInit?.body)) as {
    to: string[];
    html: string;
    text: string;
  };
  assert.deepEqual(body.to, ['staff@example.test']);
  assert.match(body.html, /&lt;Office Admin&gt;/);
  assert.match(body.text, /https:\/\/school\.example\.test\/reset-password\?token=/);
  assert.doesNotMatch(body.text, /test-server-key/);
});

test('HTTPS invitation delivery rejects provider errors without leaking provider response content', async () => {
  process.env.RESEND_API_KEY = 'test-server-key';
  process.env.EMAIL_FROM = 'verified@example.test';
  globalThis.fetch = (async () => new Response('private provider detail', { status: 403 })) as typeof fetch;

  await assert.rejects(
    sendOfficeAdminInvitationEmail({
      toEmail: 'staff@example.test',
      recipientName: 'Office Admin',
      rawResetToken: 'b'.repeat(64),
      expiresInMinutes: 15,
    }),
    /HTTP 403/
  );
});
