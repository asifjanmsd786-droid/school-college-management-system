import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EmailDeliveryError,
  isEmailConfigured,
  openAuthenticatedEmailTransport,
} from './passwordResetEmailService.ts';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.RESEND_API_KEY;
const originalFrom = process.env.RESEND_FROM;
const originalFrontendUrl = process.env.FRONTEND_URL;

function restoreEnvironment(): void {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
  if (originalFrom === undefined) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = originalFrom;
  if (originalFrontendUrl === undefined) delete process.env.FRONTEND_URL;
  else process.env.FRONTEND_URL = originalFrontendUrl;
}

test('email provider requires an API key and configured sender', () => {
  try {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM;
    assert.equal(isEmailConfigured(), false);

    process.env.RESEND_API_KEY = 'test_key';
    assert.equal(isEmailConfigured(), false);

    process.env.RESEND_FROM = 'Shawan School <noreply@example.com>';
    assert.equal(isEmailConfigured(), true);
  } finally {
    restoreEnvironment();
  }
});

test('password reset mail is sent through Resend HTTPS with escaped HTML', async () => {
  let requestUrl = '';
  const requestBodies: Record<string, unknown>[] = [];

  try {
    process.env.RESEND_API_KEY = 'test_key';
    process.env.RESEND_FROM = 'Shawan School <noreply@example.com>';
    process.env.FRONTEND_URL = 'https://school.example.com/';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requestUrl = String(input);
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    const transport = await openAuthenticatedEmailTransport();
    await transport.sendPasswordResetMail({
      toEmail: 'parent@example.com',
      recipientName: '<Parent>',
      rawResetToken: 'a'.repeat(64),
      expiresInMinutes: 15,
    });

    assert.equal(requestUrl, 'https://api.resend.com/emails');
    assert.equal(requestBodies[0]?.from, 'Shawan School <noreply@example.com>');
    assert.deepEqual(requestBodies[0]?.to, ['parent@example.com']);
    assert.equal(requestBodies[0]?.subject, 'Password Reset Request - Shawan School & College');
    assert.match(String(requestBodies[0]?.html), /&lt;Parent&gt;/);
    assert.match(String(requestBodies[0]?.text), /https:\/\/school\.example\.com\/reset-password\?token=/);
    assert.equal(transport.publicAppUrl, 'https://school.example.com');
    await transport.close();
  } finally {
    restoreEnvironment();
  }
});

test('provider rejection does not expose the provider response body', async () => {
  try {
    process.env.RESEND_API_KEY = 'test_key';
    process.env.RESEND_FROM = 'Shawan School <noreply@example.com>';
    globalThis.fetch = (async () => new Response('private provider details', { status: 401 })) as typeof fetch;

    const transport = await openAuthenticatedEmailTransport();
    await assert.rejects(
      transport.sendInquiryReplyMail({
        toEmail: 'parent@example.com',
        recipientName: 'Parent',
        referenceNo: 'INQ-1',
        subject: 'Question',
        replyMessage: 'Thank you.',
      }),
      (error: unknown) => {
        assert.ok(error instanceof EmailDeliveryError);
        assert.match(error.message, /HTTP 401/);
        assert.equal(error.message.includes('private provider details'), false);
        return true;
      },
    );
  } finally {
    restoreEnvironment();
  }
});
