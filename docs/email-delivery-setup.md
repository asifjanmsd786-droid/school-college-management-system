# Shawan School & College email delivery (no custom domain)

The backend supports a Google Apps Script mail relay as an alternative to the Resend testing sender. This lets the school send password-reset and approved inquiry emails from the Gmail account that owns the Apps Script project, without pretending to own a custom domain.

## Why this is needed

Resend's shared testing sender, onboarding@resend.dev, is restricted to the Resend account owner's inbox. It cannot deliver password-reset messages to arbitrary student, parent, teacher, or admin addresses. See the [Resend testing guidance](https://resend.com/docs/knowledge-base/how-do-i-create-an-email).

The Apps Script relay sends through the Google account that authorizes the script. A consumer Gmail account currently has a quota of 100 email recipients per day; Google Workspace quotas differ and Google may change these limits. This is suitable only for a modest school's low-volume transactional mail, not bulk mail. See [Google Apps Script quotas](https://developers.google.com/apps-script/guides/services/quotas).

## One-time Google setup

1. Sign in to the Gmail account that the school is authorized to use as its official sending mailbox.
2. Open [Google Apps Script](https://script.google.com/) and create a new standalone project named **Shawan School Email Relay**.
3. Replace the editor contents with the source file at **scripts/google-apps-script-email-relay.gs**.
4. Open **Project Settings** and add a Script Property:
   - Property: **SHAWAN_EMAIL_RELAY_SECRET**
   - Value: a newly generated random secret with at least 32 characters. Keep it private.
5. Select **authorizeShawanMailRelay** in the function selector and click **Run**. Review and grant the requested permission to send email from the account.
6. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
7. Deploy and copy the Web App URL. It must end in **/exec** and begin with **https://script.google.com/macros/s/**.
8. In Railway → **school-college-management-system** → **Variables**, add:
   - **GMAIL_APPS_SCRIPT_URL** = the Web App URL
   - **GMAIL_APPS_SCRIPT_SECRET** = the exact same secret saved in Script Properties
9. Save and allow Railway to deploy. Do not paste the secret into GitHub, source files, screenshots, or chat.

The endpoint is publicly reachable because the backend calls it without a Google user session. The relay rejects every request without the shared secret. Keep the secret long, private, and different from all account passwords. If it is exposed, replace it in both Script Properties and Railway, then redeploy the Apps Script web app if its code changed.

## Verification checklist

1. Confirm the Railway deployment is healthy.
2. Request a password reset for an account whose registered email inbox you can access.
3. Confirm the email arrives from the authorized Gmail sender. Check Spam if it is not in Inbox.
4. Open the link promptly; it expires after 15 minutes and is single-use.
5. Set a new password, confirm the old password no longer works, and confirm the new password works.
6. Repeat with a test account for each portal role: Super Admin, Admin, Teacher, Student, and Parent.

The application stores only the SHA-256 hash of the reset token, invalidates previous reset links, and signs out existing sessions after a successful password reset. The integration tests mock the mail relay; they do not prove live delivery.

## Operational limits

- Personal Gmail Apps Script quota: currently 100 recipients per day.
- If the quota is exhausted, the relay rejects the send; the backend must not claim that a reset email was delivered.
- Google may change quotas or suspend sending if the account violates its email policies.
- For higher volume or stronger institutional deliverability, move to a transactional email provider with a domain the school controls and authenticates.
