import React, { useState } from 'react';
import { Mail, ShieldCheck, Send, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { api } from '../services/api';

export const OfficeAdminManagement: React.FC = () => {
  const [name, setName] = useState('ShawanOffice');
  const [email, setEmail] = useState('staffeShawan@gmail.com');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleInvite = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setMessage(null);
    setError(null);
    try {
      const result = await api.inviteOfficeAdmin({ name: name.trim(), email: email.trim() });
      setMessage(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send the staff invitation.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="mx-auto max-w-3xl space-y-6">
      <div className="rounded-2xl bg-white border border-neutral-200 shadow-sm p-5 sm:p-7">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-emerald-50 p-3 text-emerald-900"><ShieldCheck className="w-6 h-6" /></div>
          <div>
            <h1 className="text-xl font-bold text-neutral-900">Staff Account Invitation</h1>
            <p className="mt-1 text-sm text-neutral-600">Invite a separate Office Admin. The staff member creates their own password through a secure email link.</p>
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
            <strong>Security:</strong> No password is entered or shown here. The invitation link expires after 15 minutes and can be used only once. If email delivery fails, the new account is removed.
          </div>

          {message && <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{message}</div>}
          {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}

          <button type="submit" disabled={loading || !name.trim() || !email.trim()} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-emerald-900 px-5 py-3 text-sm font-bold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            {loading ? 'Sending secure invitation…' : 'Send Office Admin Invitation'}
          </button>
        </form>
      </div>
    </section>
  );
};
