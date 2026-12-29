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
const originalTestRecipient = process.env.RESEND_TEST_RECIPIENT;
const originalAppsScriptUrl = process.env.GMAIL_APPS_SCRIPT_URL;
const originalAppsScriptSecret = process.env.GMAIL_APPS_SCRIPT_SECRET;

function restoreEnvironment(): void {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
  if (originalFrom === undefined) delete process.env.RESEND_FROM;
  else process.env.RESEND_FROM = originalFrom;
  if (originalFrontendUrl === undefined) delete process.env.FRONTEND_URL;
  else process.env.FRONTEND_URL = originalFrontendUrl;
  if (originalTestRecipient === undefined) delete process.env.RESEND_TEST_RECIPIENT;
  else process.env.RESEND_TEST_RECIPIENT = originalTestRecipient;
  if (originalAppsScriptUrl === undefined) delete process.env.GMAIL_APPS_SCRIPT_URL;
  else process.env.GMAIL_APPS_SCRIPT_URL = originalAppsScriptUrl;
  if (originalAppsScriptSecret === undefined) delete process.env.GMAIL_APPS_SCRIPT_SECRET;
  else process.env.GMAIL_APPS_SCRIPT_SECRET = originalAppsScriptSecret;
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


test('Resend sandbox sender requires and enforces a single test recipient', async () => {
  let fetchCalled = false;
  try {
    process.env.RESEND_API_KEY = 'test_key';
    process.env.RESEND_FROM = 'Shawan School <onboarding@resend.dev>';
    delete process.env.RESEND_TEST_RECIPIENT;
    assert.equal(isEmailConfigured(), false);

    process.env.RESEND_TEST_RECIPIENT = 'asifjanmsd786@gmail.com';
    assert.equal(isEmailConfigured(), true);
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    const transport = await openAuthenticatedEmailTransport();
    await assert.rejects(
      transport.sendPasswordResetMail({
        toEmail: 'student@example.com',
        recipientName: 'Student',
        rawResetToken: 'a'.repeat(64),
        expiresInMinutes: 15,
      }),
      (error: unknown) => error instanceof EmailDeliveryError && error.stage === 'recipient_guard',
    );
    assert.equal(fetchCalled, false);

    await transport.sendPasswordResetMail({
      toEmail: 'asifjanmsd786@gmail.com',
      recipientName: 'Test Recipient',
      rawResetToken: 'b'.repeat(64),
      expiresInMinutes: 15,
    });
    assert.equal(fetchCalled, true);
  } finally {
    restoreEnvironment();
  }
});


test('Google Apps Script relay receives password reset mail and confirms acceptance', async () => {
  let requestUrl = '';
  const requestBodies: Record<string, unknown>[] = [];
  try {
    process.env.GMAIL_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/test-deployment-id/exec';
    process.env.GMAIL_APPS_SCRIPT_SECRET = 'integration-test-secret-with-more-than-32-characters';
    process.env.RESEND_API_KEY = 'test_resend_key';
    process.env.RESEND_FROM = 'Shawan School <noreply@example.com>';
    process.env.FRONTEND_URL = 'https://school.example.com';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requestUrl = String(input);
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ ok: true }, { status: 200 });
    }) as typeof fetch;

    const transport = await openAuthenticatedEmailTransport();
    await transport.sendPasswordResetMail({
      toEmail: 'parent@example.test',
      recipientName: 'Parent',
      rawResetToken: 'c'.repeat(64),
      expiresInMinutes: 15,
    });

    assert.equal(requestUrl, 'https://script.google.com/macros/s/test-deployment-id/exec');
    assert.equal(requestBodies[0]?.secret, 'integration-test-secret-with-more-than-32-characters');
    assert.equal(requestBodies[0]?.to, 'parent@example.test');
    assert.equal(requestBodies[0]?.subject, 'Password Reset Request - Shawan School & College');
    assert.match(String(requestBodies[0]?.text), /https:\/\/school\.example\.com\/reset-password\?token=/);
    assert.equal(transport.publicAppUrl, 'https://school.example.com');
    await transport.close();
  } finally {
    restoreEnvironment();
  }
});

test('Google Apps Script relay must return ok true; rejected relay does not fall back to Resend', async () => {
  const requestedUrls: string[] = [];
  try {
    process.env.GMAIL_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/test-deployment-id/exec';
    process.env.GMAIL_APPS_SCRIPT_SECRET = 'integration-test-secret-with-more-than-32-characters';
    process.env.RESEND_API_KEY = 'test_resend_key';
    process.env.RESEND_FROM = 'Shawan School <noreply@example.com>';

    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrls.push(String(input));
      return Response.json({ ok: false }, { status: 200 });
    }) as typeof fetch;

    const transport = await openAuthenticatedEmailTransport();
    await assert.rejects(
      transport.sendPasswordResetMail({
        toEmail: 'parent@example.test',
        recipientName: 'Parent',
        rawResetToken: 'd'.repeat(64),
        expiresInMinutes: 15,
      }),
      (error: unknown) => error instanceof EmailDeliveryError && error.stage === 'provider_response',
    );
    assert.deepEqual(requestedUrls, ['https://script.google.com/macros/s/test-deployment-id/exec']);
  } finally {
    restoreEnvironment();
  }
});

test('invalid Apps Script configuration fails closed instead of falling back to Resend', () => {
  try {
    process.env.GMAIL_APPS_SCRIPT_URL = 'http://example.test/not-a-deployment';
    process.env.GMAIL_APPS_SCRIPT_SECRET = 'integration-test-secret-with-more-than-32-characters';
    process.env.RESEND_API_KEY = 'test_resend_key';
    process.env.RESEND_FROM = 'Shawan School <noreply@example.com>';
    assert.equal(isEmailConfigured(), false);
  } finally {
    restoreEnvironment();
  }
});
