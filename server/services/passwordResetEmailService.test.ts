import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSmtpCommand } from './passwordResetEmailService.ts';

test('SMTP commands end with the required CRLF sequence', () => {
  assert.equal(formatSmtpCommand('EHLO shawanschool.local'), 'EHLO shawanschool.local\r\n');
  assert.equal(formatSmtpCommand('QUIT'), 'QUIT\r\n');
  assert.equal(formatSmtpCommand('EHLO shawanschool.local').includes('\\\\r'), false);
});
