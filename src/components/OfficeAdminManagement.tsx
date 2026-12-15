import React, { useState } from 'react';
import { Mail, ShieldCheck, Send, CheckCircle2, AlertCircle, Loader2, Copy, Link2 } from 'lucide-react';
import { api } from '../services/api';

export const OfficeAdminManagement: React.FC = () => {
  const [name, setName] = useState('ShawanOffice');
  const [email, setEmail] = useState('staffeShawan@gmail.com');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setupUrl, setSetupUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [existingAccountDetected, setExistingAccountDetected] = useState(false);

  const handleInvite = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setMessage(null);
    setError(null);
    setSetupUrl(null);
    setCopied(false);
    setExistingAccountDetected(false);
    try {
      const result = await api.inviteOfficeAdmin({
        name: name.trim(),
        email: email.trim(),
        deliveryMode: 'manual',
      });
      setMessage(result.message);
      setSetupUrl(result.setupUrl || null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to create the staff setup link.';
      setError(message);
      setExistingAccountDetected(/already exists|already registered/i.test(message));
    } finally {
      setLoading(false);
    }
  };

  const handleExistingAccountSetup = async () => {
    setLoading(true);
    setMessage(null);
    setError(null);
    setSetupUrl(null);
    setCopied(false);
    try {
      const result = await api.generateExistingOfficeAdminSetupLink(email.trim());
      setMessage(result.message);
      setSetupUrl(result.setupUrl);
      setExistingAccountDetected(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate the existing account setup link.');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyLink = async () => {
    if (!setupUrl || !navigator.clipboard?.writeText) {
      setError('Copy is not available in this browser. Select and copy the link manually.');
      return;
    }
    try {
      await navigator.clipboard.writeText(setupUrl);
      setCopied(true);
    } catch {
      setError('Could not copy the link. Please select and copy it manually.');
    }
  };

  return (
    <section className="mx-auto max-w-3xl space-y-6">
      <div className="rounded-2xl bg-white border border-neutral-200 shadow-sm p-5 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-emerald-50 p-3 text-emerald-900"><ShieldCheck className="w-6 h-6" /></div>
          <div>
            <h1 className="text-xl font-bold text-neutral-900">Staff Account Invitation</h1>
            <p className="mt-1 text-sm text-neutral-600">Create a separate Office Admin account. The staff member sets their own password using a one-time setup link.</p>
          </div>
        </div>

        <form onSubmit={handleInvite} className="mt-6 space-y-4">
          <div>
            <label htmlFor="office-admin-name" className="mb-1.5 block text-sm font-semibold text-neutral-700">Staff name</label>
            <input id="office-admin-name" value={name} onChange={event => setName(event.target.value)} required maxLength={120} autoComplete="name" className="w-full rounded-xl border border-neutral-300 px-3 py-3 text-sm outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100" />
          </div>
          <div>
            <label htmlFor="office-admin-email" className="mb-1.5 block text-sm font-semibold text-neutral-700">Staff email</label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-neutral-400" />
              <input id="office-admin-email" type="email" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} autoComplete="email" className="w-full rounded-xl border border-neutral-300 py-3 pl-10 pr-3 text-sm outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100" />
            </div>
          </div>

          <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
            <strong>Security:</strong> No password is created or displayed. The one-time setup link expires after 15 minutes. Share it privately with the intended staff member only. Anyone with the link can set the account password.
          </div>

          {message && <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{message}</div>}
          {setupUrl && (
            <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4">
              <div className="flex items-center gap-2 text-sm font-bold text-amber-950"><Link2 className="h-4 w-4" />One-time password setup link</div>
              <input aria-label="One-time password setup link" readOnly value={setupUrl} onFocus={event => event.currentTarget.select()} className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs text-neutral-800" />
              <button type="button" onClick={handleCopyLink} className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-amber-900 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800">
                <Copy className="h-4 w-4" />{copied ? 'Link copied' : 'Copy secure link'}
              </button>
              <p className="text-xs text-amber-950">Share this link privately with ShawanOffice. It expires in 15 minutes and works once only. Do not post it publicly or send it in a group.</p>
            </div>
          )}
          {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
          {existingAccountDetected && (
            <button type="button" onClick={handleExistingAccountSetup} disabled={loading || !email.trim()} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-emerald-800 px-5 py-3 text-sm font-bold text-emerald-900 transition-colors hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-60">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
              {loading ? 'Generating secure setup link…' : 'Generate Setup Link for Existing Account'}
            </button>
          )}

          <button type="submit" disabled={loading || !name.trim() || !email.trim()} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-900 px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {loading ? 'Creating secure setup link…' : 'Create Office Admin Setup Link'}
          </button>
        </form>
      </div>
    </section>
  );
};
