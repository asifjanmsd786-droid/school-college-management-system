import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { CalendarDays, CheckCircle2, Clock3, RefreshCw, Send, XCircle } from 'lucide-react';
import { api } from '../services/api';
import type { LeaveRequest } from '../types';

type Props = { mode: 'student' | 'teacher' };

const schoolToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());

const dateLabel = (value: string) => {
  if (!value) return '—';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
};

export const LeaveRequestsPanel: React.FC<Props> = ({ mode }) => {
  const {user}=useAuth();
  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [reason, setReason] = useState('');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  const loadVersion=useRef(0);
  const load = useCallback(async () => {
    const version=++loadVersion.current;
    setLoading(true);setError('');
    try {
      const result=mode==='student'?await api.getMyLeaveRequests():await api.getTeacherLeaveRequests();
      if(version===loadVersion.current)setRequests(result.requests||[]);
    } catch(err:any) {
      if(version===loadVersion.current)setError(err?.message||'Unable to load leave requests.');
    } finally {
      if(version===loadVersion.current)setLoading(false);
    }
  },[mode,user?.id]);
  useEffect(()=>{setRequests([]);void load();return()=>{loadVersion.current+=1;};},[load]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!fromDate || !toDate || !reason.trim()) {
      setError('Please complete both dates and the reason.');
      return;
    }
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await api.createLeaveRequest({ from_date: fromDate, to_date: toDate, reason: reason.trim() });
      setReason('');
      setFromDate('');
      setToDate('');
      setMessage('Your leave request has been submitted.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Unable to submit your leave request.');
    } finally {
      setSaving(false);
    }
  };

  const review = async (requestId: string, status: 'Approved' | 'Rejected') => {
    setReviewingId(requestId);
    setError('');
    setMessage('');
    try {
      await api.reviewLeaveRequest(requestId, { status, review_note: reviewNotes[requestId] || '' });
      setMessage(`Leave request ${status.toLowerCase()}.`);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Unable to update this request.');
    } finally {
      setReviewingId(null);
    }
  };

  const statusStyle = (status: LeaveRequest['status']) =>
    status === 'Approved' ? 'bg-emerald-50 text-emerald-700' :
    status === 'Rejected' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700';

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 sm:p-7 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-neutral-900 flex items-center gap-2"><CalendarDays className="h-5 w-5" /> {mode === 'student' ? 'My Leave Requests' : 'Student Leave Approvals'}</h3>
          <p className="mt-1 text-sm text-neutral-500">{mode === 'student' ? 'Apply for leave and track the decision from your teacher.' : 'Review requests from students in your assigned classes.'}</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-xl border border-neutral-200 px-3 py-2 text-xs font-semibold hover:bg-neutral-50 disabled:opacity-50"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
      </div>

      {mode === 'student' && (
        <form onSubmit={submit} className="grid gap-3 rounded-xl bg-neutral-50 p-4 sm:grid-cols-2">
          <label className="text-xs font-semibold text-neutral-700">From date<input type="date" min={schoolToday()} value={fromDate} onChange={e => setFromDate(e.target.value)} className="mt-1 block w-full rounded-lg border border-neutral-200 bg-white p-2.5 text-sm" required /></label>
          <label className="text-xs font-semibold text-neutral-700">To date<input type="date" min={fromDate || undefined} value={toDate} onChange={e => setToDate(e.target.value)} className="mt-1 block w-full rounded-lg border border-neutral-200 bg-white p-2.5 text-sm" required /></label>
          <label className="text-xs font-semibold text-neutral-700 sm:col-span-2">Reason<textarea value={reason} onChange={e => setReason(e.target.value)} maxLength={1000} rows={3} placeholder="Explain why you need leave..." className="mt-1 block w-full rounded-lg border border-neutral-200 bg-white p-2.5 text-sm" required /></label>
          <div className="flex items-center justify-between gap-3 sm:col-span-2"><span className="text-xs text-neutral-500">{reason.length}/1000 characters</span><button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-xl bg-emerald-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-800 disabled:opacity-50"><Send className="h-3.5 w-3.5" /> {saving ? 'Submitting...' : 'Submit Request'}</button></div>
        </form>
      )}

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
      {loading ? <p className="text-sm text-neutral-500">Loading leave requests...</p> :
        requests.length === 0 ? <p className="rounded-xl border border-dashed border-neutral-300 p-7 text-center text-sm text-neutral-500">No leave requests yet.</p> :
        <div className="space-y-3">{requests.map(request => (
          <article key={request.request_id} className="rounded-xl border border-neutral-200 p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-semibold text-neutral-900">{mode === 'teacher' ? request.student_name : 'Leave application'}</p><p className="mt-1 text-xs text-neutral-500">{request.class_name} · Section {request.section} · {dateLabel(request.from_date)} – {dateLabel(request.to_date)}</p></div>
              <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusStyle(request.status)}`}>{request.status}</span>
            </div>
            <p className="whitespace-pre-wrap text-sm text-neutral-700">{request.reason}</p>
            {request.review_note && <p className="rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600"><strong>Teacher note:</strong> {request.review_note}</p>}
            {mode === 'teacher' && request.status === 'Pending' && (
              <div className="space-y-2 border-t border-neutral-100 pt-3">
                <textarea value={reviewNotes[request.request_id] || ''} onChange={e => setReviewNotes(prev => ({ ...prev, [request.request_id]: e.target.value }))} rows={2} maxLength={1000} placeholder="Optional note for the student..." className="w-full rounded-lg border border-neutral-200 p-2.5 text-sm" />
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={reviewingId !== null} onClick={() => void review(request.request_id, 'Approved')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" /> Approve</button>
                  <button type="button" disabled={reviewingId === request.request_id} onClick={() => void review(request.request_id, 'Rejected')} className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"><XCircle className="h-3.5 w-3.5" /> Reject</button>
                  {reviewingId === request.request_id && <span className="inline-flex items-center gap-1 text-xs text-neutral-500"><Clock3 className="h-3.5 w-3.5" /> Saving...</span>}
                </div>
              </div>
            )}
            {request.reviewed_at && <p className="text-[11px] text-neutral-400">Reviewed {new Date(request.reviewed_at).toLocaleString()}</p>}
          </article>
        ))}</div>}
    </section>
  );
};
