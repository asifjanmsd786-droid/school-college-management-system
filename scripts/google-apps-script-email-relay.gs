/**
 * Shawan School & College - Google Apps Script email relay.
 *
 * Deploy as a Web App that executes as the script owner. Store the shared
 * secret in Project Settings > Script properties as SHAWAN_EMAIL_RELAY_SECRET.
 * Do not put the secret in this source file.
 */
function doPost(e) {
  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '';
    const payload = JSON.parse(rawBody || '{}');
    const expectedSecret = PropertiesService.getScriptProperties()
      .getProperty('SHAWAN_EMAIL_RELAY_SECRET') || '';
    const suppliedSecret = String(payload.secret || '');

    if (!expectedSecret || !constantTimeEquals(suppliedSecret, expectedSecret)) {
      return jsonOutput({ ok: false, error: 'unauthorized' });
    }

    const to = String(payload.to || '').trim();
    const subject = String(payload.subject || '').trim();
    const body = String(payload.text || '');
    const htmlBody = String(payload.html || '');

    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)) {
      return jsonOutput({ ok: false, error: 'invalid_recipient' });
    }
    if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) {
      return jsonOutput({ ok: false, error: 'invalid_subject' });
    }
    if (!body || body.length > 20000 || htmlBody.length > 40000) {
      return jsonOutput({ ok: false, error: 'invalid_message' });
    }
    if (MailApp.getRemainingDailyQuota() < 1) {
      return jsonOutput({ ok: false, error: 'daily_quota_exceeded' });
    }

    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: body,
      htmlBody: htmlBody,
      name: 'Shawan School & College'
    });

    return jsonOutput({ ok: true });
  } catch (error) {
    // Never log message content, recipient addresses, or the shared secret.
    return jsonOutput({ ok: false, error: 'delivery_failed' });
  }
}

function authorizeShawanMailRelay() {
  // Run once from the Apps Script editor to grant the mail-sending permission.
  const remaining = MailApp.getRemainingDailyQuota();
  Logger.log('Shawan mail relay authorization completed. Remaining recipients: ' + remaining);
}

function constantTimeEquals(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function jsonOutput(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
