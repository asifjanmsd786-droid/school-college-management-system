import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, X, RefreshCw, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';
import type { Student, PermissionConsent } from '../types';

type Props = { students: Student[]; role: 'student' | 'parent' };
const statusTone: Record<PermissionConsent['status'], string> = {
  Pending: 'bg-amber-50 text-amber-800', Granted: 'bg-emerald-50 text-emerald-800',
  Declined: 'bg-rose-50 text-rose-800', Cancelled: 'bg-neutral-100 text-neutral-600',
};

export const PermissionConsentsPanel: React.FC<Props> = ({ students, role }) => {
  const [rows, setRows] = useState<PermissionConsent[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersion=useRef(0);
  const load = useCallback(async (targetPage:number=1) => {
    const version=++loadVersion.current;
    setLoading(true); setError('');
    try { const result = await api.getMyPermissionConsents({page:targetPage,limit:20}); if(version===loadVersion.current){setRows(result.consents || []);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));} }
    catch (e: any) { if(version===loadVersion.current)setError(e.message || 'Unable to load permission requests.'); }
    finally { if(version===loadVersion.current)setLoading(false); }
  }, []);
  const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
  useEffect(() => { setRows([]);setError('');setPage(1);setTotal(0);setHasMore(false);if(!students.length){loadVersion.current+=1;setLoading(false);return;}void load(1);return()=>{loadVersion.current+=1;}; }, [load,studentScopeKey]);
  const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
  const respond = async (row: PermissionConsent, response: 'Granted' | 'Declined') => {
    setSaving(row.consent_id); setError(''); setNotice('');
    try {
      await api.respondToPermissionConsent(row.consent_id, response, (notes[row.consent_id] || '').trim());
      setNotice('Your response has been recorded as ' + response + '.');
      await load(page);
    } catch (e: any) { setError(e.message || 'Unable to save your response.'); }
    finally { setSaving(null); }
  };
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><ShieldCheck className="h-5 w-5"/> Permission &amp; Consent</h2>
        <p className="mt-1 text-sm text-neutral-500">{role === 'parent' ? 'Review school permissions and respond for your verified linked children.' : 'View school permission requests and your parent or guardian response.'}</p></div>
      <button type="button" onClick={() => void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button>
    </div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    {loading ? <p className="py-8 text-center text-sm text-neutral-500">Loading consent requests...</p> :
      visibleRows.length === 0 ? <p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">There are no permission requests for your profile yet.</p> :
      <div className="space-y-3">{visibleRows.map(row => <article key={row.consent_id} className="rounded-xl border bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.consent_type} · {row.student_name}</p>
          <h3 className="mt-1 font-bold text-neutral-900">{row.title}</h3>
          <p className="mt-1 text-xs text-neutral-500">{row.class_name} {row.section} · Event: {row.event_date} · Reply by: {row.due_date}</p>
        </div><span className={'rounded-full px-3 py-1 text-xs font-bold '+statusTone[row.status]}>{row.status}</span></div>
        {row.description && <p className="mt-3 whitespace-pre-wrap text-sm text-neutral-700">{row.description}</p>}
        {row.status !== 'Pending' && row.parent_response_note && <p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">Parent note: {row.parent_response_note}</p>}
        {role === 'parent' && row.status === 'Pending' && <div className="mt-4 space-y-2">
          <label className="block text-xs font-semibold text-neutral-600">Optional note<textarea rows={2} maxLength={600} value={notes[row.consent_id] || ''} onChange={e => setNotes(p => ({...p, [row.consent_id]: e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm" placeholder="Add a note for the school (optional)"/></label>
          <div className="flex flex-wrap gap-2"><button type="button" disabled={saving === row.consent_id} onClick={() => void respond(row, 'Granted')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"><Check className="h-4 w-4"/>{saving===row.consent_id?'Saving...':'Grant permission'}</button>
            <button type="button" disabled={saving === row.consent_id} onClick={() => void respond(row, 'Declined')} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>Decline</button></div>
        </div>}
        {role === 'student' && row.status === 'Pending' && <p className="mt-3 text-xs text-amber-700">Awaiting parent or guardian response. Students cannot submit consent on behalf of a guardian.</p>}
      </article>)}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>void load(page-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>void load(page+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
    {role === 'parent' && students.length === 0 && <p className="text-xs text-neutral-500">No linked children are currently available on this account.</p>}
  </section>;
};
