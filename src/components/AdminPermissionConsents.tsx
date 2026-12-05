import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Plus, RefreshCw, X, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';
import type { Student, PermissionConsent } from '../types';

type Props = { students: Student[] };
const getPakistanToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const initialForm = { student_id: '', consent_type: 'Trip' as PermissionConsent['consent_type'], title: '', description: '', event_date: '', due_date: '' };

export const AdminPermissionConsents: React.FC<Props> = ({ students }) => {
  const today=getPakistanToday();
  const [rows, setRows] = useState<PermissionConsent[]>([]);
  const [form, setForm] = useState(initialForm);
  const [filter, setFilter] = useState<'All' | PermissionConsent['status']>('Pending');
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [statusCounts,setStatusCounts]=useState<Record<string,number>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersion=useRef(0);
  const load = useCallback(async (targetPage:number=page) => {
    const version=++loadVersion.current;
    setLoading(true); setError('');
    try {
      const result = await api.getAdminPermissionConsents({page:targetPage,limit:20,status:filter});
      if(version===loadVersion.current){setRows(result.consents || []);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));setStatusCounts(result.status_counts||{});}
    }
    catch (e: any) { if(version===loadVersion.current)setError(e.message || 'Unable to load consent requests.'); }
    finally { if(version===loadVersion.current)setLoading(false); }
  }, [page,filter]);
  useEffect(() => { void load(page); return()=>{loadVersion.current+=1;}; }, [load,page]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await api.createPermissionConsent(form);
      setForm(initialForm); setPage(1); setNotice('Permission request created and made available to the linked parent.');
      await load(1);
    } catch (e: any) { setError(e.message || 'Unable to create permission request.'); }
    finally { setSaving(false); }
  };
  const cancel = async (row: PermissionConsent) => {
    setActionId(row.consent_id); setError(''); setNotice('');
    try { await api.cancelPermissionConsent(row.consent_id); setNotice('Pending permission request cancelled.'); await load(); }
    catch (e: any) { setError(e.message || 'Unable to cancel request.'); }
    finally { setActionId(null); }
  };
  const visible = rows;
  const counts = statusCounts;
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><ShieldCheck className="h-5 w-5"/> Permission &amp; Consent Management</h2><p className="mt-1 text-sm text-neutral-500">Issue school consent forms and track verified parent responses.</p></div>
      <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    {students.length===0&&<p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">No active student records are available. Add or activate a student before creating a permission request.</p>}
    <form onSubmit={create} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2">
      <div className="sm:col-span-2"><h3 className="flex items-center gap-2 font-bold text-neutral-900"><Plus className="h-4 w-4"/>Create permission request</h3></div>
      <label className="text-sm font-medium">Student<select required value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
      <label className="text-sm font-medium">Consent category<select value={form.consent_type} onChange={e=>setForm(p=>({...p,consent_type:e.target.value as PermissionConsent['consent_type']}))} className="mt-1 w-full rounded-lg border p-2.5">{(['Trip','Activity','Media','Medical','Other'] as const).map(t=><option key={t}>{t}</option>)}</select></label>
      <label className="text-sm font-medium sm:col-span-2">Title<input required minLength={3} maxLength={160} value={form.title} onChange={e=>setForm(p=>({...p,title:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="e.g. Science museum educational visit"/></label>
      <label className="text-sm font-medium">Event date<input required type="date" min={today} value={form.event_date} onChange={e=>setForm(p=>({...p,event_date:e.target.value,due_date:p.due_date&&p.due_date<=e.target.value?p.due_date:''}))} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium">Response deadline<input required type="date" min={today} max={form.event_date || undefined} value={form.due_date} onChange={e=>setForm(p=>({...p,due_date:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium sm:col-span-2">Details<textarea rows={3} maxLength={1200} value={form.description} onChange={e=>setForm(p=>({...p,description:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Explain the activity, arrangements, or permission being requested"/></label>
      <div className="sm:col-span-2 flex justify-end"><button disabled={saving||students.length===0||!form.student_id||form.title.trim().length<3||!form.event_date||!form.due_date||form.due_date>form.event_date} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Plus className="h-4 w-4"/>{saving?'Creating...':'Issue consent request'}</button></div>
    </form>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{(['Pending','Granted','Declined','Cancelled'] as const).map(s=><div key={s} className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">{s}</p><p className="text-2xl font-bold">{counts[s]||0}</p></div>)}</div>
    <div className="flex flex-wrap gap-2">{(['Pending','Granted','Declined','Cancelled','All'] as const).map(s=><button type="button" key={s} onClick={()=>{setPage(1);setFilter(s);}} className={'rounded-full px-3 py-1.5 text-sm font-semibold '+(filter===s?'bg-neutral-900 text-white':'border bg-white text-neutral-600')}>{s}</button>)}</div>
    {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading consent requests...</p>:visible.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No {filter.toLowerCase()} requests.</p>:<div className="space-y-3">{visible.map(row=><article key={row.consent_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.consent_type} · {row.student_name}</p><h3 className="mt-1 font-bold text-neutral-900">{row.title}</h3><p className="text-xs text-neutral-500">{row.class_name} {row.section} · Event {row.event_date} · Deadline {row.due_date}</p><p className="mt-2 text-sm text-neutral-700">{row.description}</p></div><span className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-bold">{row.status}</span></div>
      {row.status==='Granted'||row.status==='Declined'?<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">Responded by {row.parent_name||'Verified parent'} {row.responded_at? '· '+new Date(row.responded_at).toLocaleString():''}{row.parent_response_note?' · '+row.parent_response_note:''}</p>:null}
      {row.status==='Pending'&&<div className="mt-3 flex justify-end"><button type="button" disabled={actionId!==null} onClick={()=>void cancel(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>{actionId===row.consent_id?'Cancelling...':'Cancel request'}</button></div>}
    </article>)}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>setPage(p=>p+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
  </section>;
};
