# Production file storage and AI readiness

This repository uses Railway for the Node.js API and MongoDB Atlas for database records.

## 1. Persistent document uploads

Uploaded document metadata is stored in MongoDB, but the file bytes are written to the API service filesystem. A Railway service filesystem is not a durable document store unless a persistent volume is mounted.

Before enabling production document uploads:

1. Open the Railway project `proud-sparkle` and the production service `school-college-management-system`.
2. Add a persistent volume to that service with mount path `/data`.
3. Set the service variable `UPLOAD_STORAGE_DIR` to `/data/uploads`.
4. Redeploy the service only after reviewing the staged configuration.
5. Verify that a permitted test document can be uploaded, retrieved, and still retrieved after a controlled service redeploy.

The application creates the configured upload directory and its private subdirectory. Private documents must continue to be accessed through the authenticated document endpoint; do not expose the private directory as a static web directory.

**Important:** Do not change the live Railway variable or attach a volume as part of a code-only pull request. Existing local-filesystem uploads are not automatically copied to a newly attached volume. Any required file migration must be planned and verified separately.

## 2. Admin AI (Google Gemini)

The backend reads `GEMINI_API_KEY` only from the server environment. It must never be added to a `VITE_*` variable, committed to Git, or pasted into a chat.

The currently connected Railway production service does not have a variable named `GEMINI_API_KEY`. Until the owner adds a valid key in Railway's private Variables interface and the backend successfully verifies connectivity, the generative AI provider is not configured. Deterministic, role-authorized MongoDB school tools are separate from the Gemini provider.

The model defaults to `gemini-3.8-flash`; keep that existing project default unless a supported model change is intentionally tested.

## 3. Integrations that are not live gateways

- SMS is currently simulated/disabled; the application must not report simulated messages as delivered.
- Payment gateway settings default to Sandbox. Do not represent sandbox payment setup as live settlement.
- Enabling a real provider requires the school's own provider account, credentials, callback/webhook configuration, and end-to-end verification. Do not add secrets to this repository.

## 4. Release verification

A successful build and automated test run do not prove that live provider credentials, persistent file storage, payment settlement, SMS delivery, or every portal workflow works in production. Verify those independently before declaring the project production-complete.
