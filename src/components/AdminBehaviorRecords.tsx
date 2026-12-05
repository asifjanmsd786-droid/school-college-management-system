import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Award, Check, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import type { Student, StudentBehaviorRecord } from '../types';

type Props = { students: Student[] };
const meritTypes: StudentBehaviorRecord['record_type'][] = ['Achievement','Leadership','GoodConduct','Improvement'];
const disciplineTypes: StudentBehaviorRecord['record_type'][] = ['Warning','Misconduct','Bullying','Other'];
const getPakistanToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const emptyForm = (today:string) => ({ student_id: '', category: 'Merit' as StudentBehaviorRecord['category'], record_type: 'Achievement' as StudentBehaviorRecord['record_type'], severity: 'Low' as StudentBehaviorRecord['severity'], title: '', description: '', record_date: today });

export const AdminBehaviorRecords: React.FC<Props> = ({ students }) => {
  const { user } = useAuth();
  const isTeacher = user?.role === 'teacher';
  const today=getPakistanToday();
  const [rows, setRows] = useState<StudentBehaviorRecord[]>([]);
  const [form, setForm] = useState(()=>emptyForm(today));
  const [filter, setFilter] = useState<'All' | StudentBehaviorRecord['status']>('PendingReview');
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [statusCounts,setStatusCounts]=useState<Record<string,number>>({});
  const [notes, setNotes] = useState<Record<string,string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionId, setActionId] = useState<string|null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersion=useRef(0);
  const load = useCallback(async (targetPage:number=page) => {
    const version=++loadVersion.current;
    setLoading(true); setError('');
    try {
      const result = isTeacher ? await api.getTeacherBehaviorRecords({page:targetPage,limit:20}) : await api.getAdminBehaviorRecords({page:targetPage,limit:20,status:filter});
      if(version===loadVersion.current){setRows(result.records || []);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));if(!isTeacher)setStatusCounts((result as any).status_counts||{});}
    }
    catch (e:any) { if(version===loadVersion.current)setError(e.message || 'Unable to load behavior records.'); }
    finally { if(version===loadVersion.current)setLoading(false); }
  }, [isTeacher,user?.id,page,filter]);
  useEffect(() => { setRows([]); void load(page); return()=>{loadVersion.current+=1;}; }, [load,page]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await api.createTeacherBehaviorRecord(form);
      setForm(emptyForm(getPakistanToday()));
      setNotice('Record submitted for school administration review.');
      setPage(1);
      await load(1);
    } catch (e:any) { setError(e.message || 'Unable to submit record.'); }
    finally { setSaving(false); }
  };
  const review = async (row: StudentBehaviorRecord, status: 'Approved'|'Dismissed') => {
    const note = (notes[row.record_id] || '').trim();
    if (status === 'Dismissed' && note.length < 3) { setError('A reason of at least 3 characters is required to dismiss a record.'); return; }
    setActionId(row.record_id); setError(''); setNotice('');
    try { await api.reviewBehaviorRecord(row.record_id, status, note); setNotice('Record '+status.toLowerCase()+'.'); await load(page); }
    catch (e:any) { setError(e.message || 'Unable to review record.'); }
    finally { setActionId(null); }
  };
  const visible = isTeacher ? rows.filter(row => filter === 'All' || row.status === filter) : rows;
  const types = form.category === 'Merit' ? meritTypes : disciplineTypes;
  const counts = isTeacher ? rows.reduce((acc,row)=>({...acc,[row.status]:(acc[row.status]||0)+1}),{} as Record<string,number>) : statusCounts;
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Award className="h-5 w-5"/> Student Behavior &amp; Merit Records</h2><p className="mt-1 text-sm text-neutral-500">{isTeacher?'Submit positive achievements or conduct concerns for administration review.':'Review teacher-submitted merit and discipline records before they become visible to families.'}</p></div><button type="button" onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    {isTeacher&&students.length===0&&<p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">No active students are available in your assigned classes. Ask the school administrator to verify your class and section assignments.</p>}
    {isTeacher&&<form onSubmit={create} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2">
      <div className="sm:col-span-2"><h3 className="font-bold text-neutral-900">Submit student record</h3><p className="mt-1 text-xs text-neutral-500">Only students in your assigned class and section will be accepted by the server.</p></div>
      <label className="text-sm font-medium">Student<select required value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
      <label className="text-sm font-medium">Category<select value={form.category} onChange={e=>setForm(p=>({...p,category:e.target.value as StudentBehaviorRecord['category'],record_type:e.target.value==='Merit'?'Achievement':'Warning'}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="Merit">Merit / Positive</option><option value="Discipline">Discipline / Concern</option></select></label>
      <label className="text-sm font-medium">Record type<select value={form.record_type} onChange={e=>setForm(p=>({...p,record_type:e.target.value as StudentBehaviorRecord['record_type']}))} className="mt-1 w-full rounded-lg border p-2.5">{types.map(t=><option key={t} value={t}>{t.replace(/([A-Z])/g,' $1').trim()}</option>)}</select></label>
      <label className="text-sm font-medium">Severity<select value={form.severity} onChange={e=>setForm(p=>({...p,severity:e.target.value as StudentBehaviorRecord['severity']}))} className="mt-1 w-full rounded-lg border p-2.5"><option>Low</option><option>Medium</option><option>High</option></select></label>
      <label className="text-sm font-medium">Record date<input required type="date" max={today} value={form.record_date} onChange={e=>setForm(p=>({...p,record_date:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium sm:col-span-2">Title<input required minLength={3} maxLength={160} value={form.title} onChange={e=>setForm(p=>({...p,title:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Brief title"/></label>
      <label className="text-sm font-medium sm:col-span-2">Details<textarea required minLength={5} maxLength={1600} rows={3} value={form.description} onChange={e=>setForm(p=>({...p,description:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Provide objective, factual details. Avoid unnecessary sensitive information."/></label>
      <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!form.student_id||form.title.trim().length<3||form.description.trim().length<5} className="rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving?'Submitting...':'Submit for review'}</button></div>
    </form>}
    <div className="grid grid-cols-3 gap-2"><div className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Pending review</p><p className="text-2xl font-bold">{counts.PendingReview||0}</p></div><div className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Approved</p><p className="text-2xl font-bold">{counts.Approved||0}</p></div><div className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Dismissed</p><p className="text-2xl font-bold">{counts.Dismissed||0}</p></div></div>
    <div className="flex flex-wrap gap-2">{(['PendingReview','Approved','Dismissed','All'] as const).map(s=><button type="button" key={s} onClick={()=>{setPage(1);setFilter(s);}} className={'rounded-full px-3 py-1.5 text-sm font-semibold '+(filter===s?'bg-neutral-900 text-white':'border bg-white text-neutral-600')}>{s==='PendingReview'?'Pending Review':s}</button>)}</div>
    {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading records...</p>:visible.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No {filter==='All'?'':filter.toLowerCase()} records found.</p>:<div className="space-y-3">{visible.map(row=><article key={row.record_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.category} · {row.record_type} · {row.severity}</p><h3 className="mt-1 font-bold text-neutral-900">{row.title}</h3><p className="text-xs text-neutral-500">{row.student_name} · {row.class_name} {row.section} · {row.record_date}</p><p className="mt-2 whitespace-pre-wrap text-sm text-neutral-700">{row.description}</p><p className="mt-2 text-xs text-neutral-500">Recorded by {row.created_by_name}</p></div><span className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-bold">{row.status==='PendingReview'?'Pending Review':row.status}</span></div>
      {row.reviewer_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">Review note: {row.reviewer_note}</p>}
      {!isTeacher&&row.status==='PendingReview'&&<div className="mt-4 space-y-2"><label className="block text-xs font-semibold text-neutral-600">Admin note / dismissal reason<textarea rows={2} maxLength={800} value={notes[row.record_id]||''} onChange={e=>setNotes(p=>({...p,[row.record_id]:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm" placeholder="Required only when dismissing"/></label><div className="flex flex-wrap gap-2"><button type="button" disabled={actionId!==null} onClick={()=>void review(row,'Approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"><Check className="h-4 w-4"/>Approve</button><button type="button" disabled={actionId!==null} onClick={()=>void review(row,'Dismissed')} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>Dismiss</button></div></div>}
    </article>)}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} records</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>setPage(p=>p+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
  </section>;
};
