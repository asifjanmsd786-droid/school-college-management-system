import test from 'node:test';
import assert from 'node:assert/strict';
import { getFrontendBaseUrl, getSmtpConfig } from './passwordResetEmailService.ts';

const ENV_KEYS = [
  'NODE_ENV',
  'RAILWAY_ENVIRONMENT_NAME',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'FRONTEND_URL',
  'APP_PUBLIC_URL',
  'CORS_ORIGIN',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
  'SMTP_SECURE',
] as const;

function withEnv(values: Record<string, string | undefined>, callback: () => void): void {
  const previous = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) previous.set(key, process.env[key]);
  try {
    for (const key of ENV_KEYS) {
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        const value = values[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      } else {
        delete process.env[key];
      }
    }
    callback();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const smtpValues = {
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '587',
  SMTP_USER: 'demo-user',
  SMTP_PASS: 'demo-password-not-a-real-secret',
  SMTP_FROM: 'School Portal <no-reply@example.com>',
};

test('production SMTP refuses localhost reset links', () => {
  withEnv({
    ...smtpValues,
    NODE_ENV: 'test',
    VERCEL: '1',
    VERCEL_ENV: 'production',
    FRONTEND_URL: 'http://localhost:5173',
    APP_PUBLIC_URL: 'https://school.example.com',
  }, () => {
    assert.equal(getSmtpConfig(), null);
  });
});

test('production SMTP can use the deployment-specific Vercel HTTPS URL when no stable origin is configured', () => {
  withEnv({
    ...smtpValues,
    NODE_ENV: 'test',
    VERCEL: '1',
    VERCEL_ENV: 'preview',
    VERCEL_URL: 'school-college-preview.vercel.app',
  }, () => {
    assert.equal(getSmtpConfig()?.publicAppUrl, 'https://school-college-preview.vercel.app');
  });
});

test('production SMTP accepts the configured HTTPS integrated application origin', () => {
  withEnv({
    ...smtpValues,
    NODE_ENV: 'test',
    VERCEL: '1',
    VERCEL_ENV: 'production',
    FRONTEND_URL: 'https://school.example.com/',
    APP_PUBLIC_URL: 'https://school.example.com',
  }, () => {
    assert.equal(getSmtpConfig()?.publicAppUrl, 'https://school.example.com');
  });
});

test('local development may use the Vite localhost origin for reset links', () => {
  withEnv({
    ...smtpValues,
    NODE_ENV: 'development',
    FRONTEND_URL: 'http://localhost:5173/',
  }, () => {
    assert.equal(getSmtpConfig()?.publicAppUrl, 'http://localhost:5173');
  });
});
