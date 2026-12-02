import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock3, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { api, type AdminRefundRequest } from '../services/api';

type Filter = 'all' | 'Pending' | 'Approved' | 'Rejected';

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('en-PK', { style: 'currency', currency: currency || 'PKR', maximumFractionDigits: 2 }).format(Number(amount) || 0);

const dateLabel = (value?: string) => value ? new Date(value).toLocaleString() : '—';

export const AdminRefundManagement: React.FC = () => {
  const [rows, setRows] = useState<AdminRefundRequest[]>([]);
  const [filter, setFilter] = useState<Filter>('Pending');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [disbursementForms, setDisbursementForms] = useState<Record<string, { method: 'Cash' | 'Bank Transfer' | 'Bank Deposit' | 'Easypaisa / JazzCash'; reference: string; note: string }>>({});
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersion = useRef(0);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.getAdminRefundRequests('all');
      if (version === loadVersion.current) setRows(Array.isArray(result) ? result : []);
    } catch (err: any) {
      if (version === loadVersion.current) setError(err?.message || 'Refund requests could not be loaded.');
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
    return () => { loadVersion.current += 1; };
  }, [load]);

  const visibleRows = useMemo(() => filter === 'all' ? rows : rows.filter(row => row.approval_status === filter), [rows, filter]);

  const counts = useMemo(() => rows.reduce((acc, row) => {
    acc[row.approval_status] = (acc[row.approval_status] || 0) + 1;
    return acc;
  }, { Pending: 0, Approved: 0, Rejected: 0 } as Record<string, number>), [rows]);

  const review = async (row: AdminRefundRequest, decision: 'approve' | 'reject') => {
    const reason = (reasons[row.id] || '').trim();
    if (decision === 'reject' && reason.length < 3) {
      setError('Rejection reason kam az kam 3 characters ka hona chahiye.');
      return;
    }
    const confirmed = window.confirm(
      decision === 'approve'
        ? 'Approve this refund accounting reversal? This does not confirm that money has been disbursed.'
        : 'Reject this refund request? No fee balance will be changed.'
    );
    if (!confirmed) return;
    setActionId(row.id);
    setError('');
    setNotice('');
    try {
      const result = decision === 'approve'
        ? await api.approveAdminRefund(row.id)
        : await api.rejectAdminRefund(row.id, reason);
      setNotice(result.message || 'Refund request updated.');
      setReasons(current => ({ ...current, [row.id]: '' }));
      await load();
    } catch (err: any) {
      setError(err?.message || 'Unable to review this refund request.');
    } finally {
      setActionId(null);
    }
  };

  const completeDisbursement = async (row: AdminRefundRequest) => {
    const form = disbursementForms[row.id] || { method: 'Cash' as const, reference: '', note: '' };
    const reference = form.reference.trim();
    if (reference.length < 3) {
      setError('External payment reference kam az kam 3 characters ka hona chahiye.');
      return;
    }
    const confirmed = window.confirm('Kya funds waqai student/parent ko return ho chukay hain? Sirf actual completed payment ke baad confirm karein.');
    if (!confirmed) return;
    setActionId(row.id);
    setError('');
    setNotice('');
    try {
      const result = await api.completeAdminRefundDisbursement(row.id, {
        disbursement_method: form.method,
        disbursement_reference: reference,
        ...(form.note.trim() ? { disbursement_note: form.note.trim() } : {}),
      });
      setNotice(result.message || 'Refund disbursement recorded.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Unable to record refund disbursement.');
    } finally {
      setActionId(null);
    }
  };

  return (
    <section className="space-y-6">
      <div className="rounded-3xl bg-gradient-to-br from-slate-950 via-slate-900 to-emerald-950 p-6 sm:p-8 text-white shadow-xl">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-emerald-300/20 bg-emerald-300/10 px-3 py-1 text-xs font-semibold text-emerald-200">
              <ShieldCheck className="h-4 w-4" /> Finance controls
            </div>
            <h2 className="text-2xl font-bold sm:text-3xl">Refund Management</h2>
            <p className="mt-2 max-w-2xl text-sm text-slate-300">Review refund requests with an independent administrator. Approval records the accounting reversal; it does not confirm that funds have been returned.</p>
          </div>
          <button onClick={() => void load()} disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold hover:bg-white/15 disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: 'Pending review', value: counts.Pending, icon: Clock3, tone: 'amber' },
          { label: 'Approved', value: counts.Approved, icon: CheckCircle2, tone: 'emerald' },
          { label: 'Rejected', value: counts.Rejected, icon: XCircle, tone: 'rose' },
        ].map(item => (
          <div key={item.label} className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{item.label}</span>
              <item.icon className="h-5 w-5 text-neutral-400" />
            </div>
            <div className="mt-2 text-2xl font-bold text-neutral-900">{item.value}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        {(['Pending', 'Approved', 'Rejected', 'all'] as Filter[]).map(value => (
          <button key={value} onClick={() => setFilter(value)} className={`rounded-xl px-4 py-2 text-xs font-bold transition-colors ${filter === value ? 'bg-slate-900 text-white' : 'border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-50'}`}>
            {value === 'all' ? 'All requests' : value}
          </button>
        ))}
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</div>}

      {loading ? (
        <div className="rounded-2xl border border-neutral-200 bg-white p-10 text-center text-sm text-neutral-500"><RefreshCw className="mx-auto mb-3 h-5 w-5 animate-spin" />Loading refund requests…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 bg-white p-10 text-center">
          <ShieldCheck className="mx-auto mb-3 h-8 w-8 text-neutral-300" />
          <h3 className="font-bold text-neutral-800">No refund requests found</h3>
          <p className="mt-1 text-sm text-neutral-500">There are no requests in this filter right now.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {visibleRows.map(row => (
            <article key={row.id} className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-neutral-900">{row.refund_reference}</h3>
                    <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${row.approval_status === 'Pending' ? 'bg-amber-100 text-amber-800' : row.approval_status === 'Approved' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>{row.approval_status}</span>
                  </div>
                  <p className="mt-1 text-xs text-neutral-500">Requested by {row.requested_by_name} ({row.requested_by_role}) · {dateLabel(row.created_at)}</p>
                </div>
                <div className="text-left sm:text-right">
                  <div className="text-xl font-extrabold text-neutral-900">{money(row.refund_amount, row.currency)}</div>
                  <div className="text-xs text-neutral-500">Disbursement: {row.disbursement_status}</div>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl bg-neutral-50 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
                <div><span className="block text-[10px] font-bold uppercase text-neutral-400">Payment reference</span><span className="font-semibold text-neutral-800">{row.payment_reference || '—'}</span></div>
                <div><span className="block text-[10px] font-bold uppercase text-neutral-400">Original receipt</span><span className="font-semibold text-neutral-800">{row.original_receipt_no || '—'}</span></div>
                <div><span className="block text-[10px] font-bold uppercase text-neutral-400">Student ID</span><span className="font-semibold text-neutral-800">{row.student_id || '—'}</span></div>
              </div>
              <div className="mt-4">
                <span className="text-[10px] font-bold uppercase tracking-wide text-neutral-400">Reason</span>
                <p className="mt-1 whitespace-pre-wrap text-sm text-neutral-700">{row.reason}</p>
              </div>
              {row.approval_status === 'Pending' ? (
                <div className="mt-5 border-t border-neutral-100 pt-4">
                  <label className="mb-1.5 block text-xs font-bold text-neutral-600" htmlFor={`refund-reject-${row.id}`}>Rejection reason (required only when rejecting)</label>
                  <textarea id={`refund-reject-${row.id}`} value={reasons[row.id] || ''} onChange={event => setReasons(current => ({ ...current, [row.id]: event.target.value }))} rows={2} maxLength={1000} placeholder="Explain why this request is being rejected…" className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100" />
                  <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <button onClick={() => void review(row, 'reject')} disabled={actionId === row.id} className="inline-flex items-center gap-2 rounded-xl border border-rose-200 px-4 py-2.5 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
                      <XCircle className="h-4 w-4" /> Reject
                    </button>
                    <button onClick={() => void review(row, 'approve')} disabled={actionId === row.id} className="inline-flex items-center gap-2 rounded-xl bg-emerald-800 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-900 disabled:opacity-50">
                      {actionId === row.id ? <RefreshCw className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />} Approve accounting reversal
                    </button>
                  </div>
                  <p className="mt-2 text-right text-[11px] text-neutral-400">Requester cannot review their own refund request. Approval is not proof of disbursement.</p>
                </div>
              ) : (
                <div className="mt-4 border-t border-neutral-100 pt-3 text-xs text-neutral-500">
                  Reviewed by {row.reviewed_by_name || '—'} · {dateLabel(row.reviewed_at)}
                  {row.rejection_reason ? <p className="mt-1 text-rose-700">Rejection: {row.rejection_reason}</p> : null}
                </div>
              )}
              {row.approval_status === 'Approved' && row.disbursement_status !== 'Completed' ? (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
                  <p className="text-xs font-semibold text-amber-900">Record an actual completed return</p>
                  <p className="mt-1 text-xs text-amber-800">This does not send money. Confirm only after cash/bank/mobile-wallet funds have already been returned. The requester and approving reviewer cannot record it.</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <select aria-label="Disbursement method" value={(disbursementForms[row.id] || { method: 'Cash' }).method} onChange={event => setDisbursementForms(current => ({ ...current, [row.id]: { method: event.target.value as 'Cash' | 'Bank Transfer' | 'Bank Deposit' | 'Easypaisa / JazzCash', reference: current[row.id]?.reference || '', note: current[row.id]?.note || '' } }))} className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm">
                      <option>Cash</option><option>Bank Transfer</option><option>Bank Deposit</option><option>Easypaisa / JazzCash</option>
                    </select>
                    <input aria-label="External payment reference" maxLength={160} value={disbursementForms[row.id]?.reference || ''} onChange={event => setDisbursementForms(current => ({ ...current, [row.id]: { method: current[row.id]?.method || 'Cash', reference: event.target.value, note: current[row.id]?.note || '' } }))} placeholder="External receipt / transaction reference" className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm" />
                    <input aria-label="Disbursement note" maxLength={1000} value={disbursementForms[row.id]?.note || ''} onChange={event => setDisbursementForms(current => ({ ...current, [row.id]: { method: current[row.id]?.method || 'Cash', reference: current[row.id]?.reference || '', note: event.target.value } }))} placeholder="Optional note" className="rounded-xl border border-amber-200 bg-white px-3 py-2 text-sm sm:col-span-2" />
                  </div>
                  <div className="mt-3 flex justify-end">
                    <button onClick={() => void completeDisbursement(row)} disabled={actionId === row.id} className="rounded-xl bg-amber-800 px-4 py-2.5 text-xs font-bold text-white hover:bg-amber-900 disabled:opacity-50">{actionId === row.id ? 'Saving…' : 'Confirm funds returned'}</button>
                  </div>
                </div>
              ) : null}
              {row.disbursement_status === 'Completed' ? (
                <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                  Returned via {row.disbursement_method || '—'} · Reference: {row.disbursement_reference || '—'} · {dateLabel(row.disbursed_at)} · Recorded by {row.disbursed_by_name || '—'}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
};
