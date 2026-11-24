import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Send, Wallet, X } from 'lucide-react';
import { api } from '../services/api';
import type { Student, StudentSupportRequest } from '../types';

type Props = { students: Student[] };
const academicYear = () => { const y = new Date().getFullYear(); return y + '-' + (y + 1); };
const statusTone: Record<StudentSupportRequest['status'],string> = {
  Pending:'bg-amber-50 text-amber-800', Approved:'bg-emerald-50 text-emerald-800',
  Rejected:'bg-rose-50 text-rose-800', Withdrawn:'bg-neutral-100 text-neutral-600',
};
export const SupportRequestsPanel: React.FC<Props> = ({students}) => {
  const [rows,setRows]=useState<StudentSupportRequest[]>([]);
  const [form,setForm]=useState({student_id:students[0]?.id||'',request_type:'Scholarship' as StudentSupportRequest['request_type'],academic_year:academicYear(),reason:'',requested_support:''});
  const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[actionId,setActionId]=useState<string|null>(null);
  const [error,setError]=useState(''),[notice,setNotice]=useState('');
  const loadVersion=useRef(0);
  const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const r=await api.getMySupportRequests();if(version===loadVersion.current)setRows(r.requests||[]);}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load applications.');}finally{if(version===loadVersion.current)setLoading(false);}},[]);
  const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
  useEffect(()=>{setRows([]);setError('');if(!students.length){loadVersion.current+=1;setLoading(false);return;}void load();return()=>{loadVersion.current+=1;};},[load,studentScopeKey]);
  useEffect(()=>{if(students.some(student=>student.id===form.student_id))return;setForm(p=>({...p,student_id:students[0]?.id||''}));},[students,form.student_id]);
  const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
  const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.createSupportRequest(form);setForm(p=>({...p,reason:'',requested_support:''}));setNotice('Your application has been submitted for school review.');await load();}catch(e:any){setError(e.message||'Unable to submit application.');}finally{setSaving(false);}};
  const withdraw=async(row:StudentSupportRequest)=>{setActionId(row.request_id);setError('');setNotice('');try{await api.withdrawSupportRequest(row.request_id);setNotice('Pending application withdrawn.');await load();}catch(e:any){setError(e.message||'Unable to withdraw application.');}finally{setActionId(null);}};
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Wallet className="h-5 w-5"/> Scholarship &amp; Fee Concession</h2><p className="mt-1 text-sm text-neutral-500">Apply for school support and track the administration's decision.</p></div><button type="button" onClick={()=>void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    <form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2">
      <label className="text-sm font-medium">Student<select required value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
      <label className="text-sm font-medium">Application type<select value={form.request_type} onChange={e=>setForm(p=>({...p,request_type:e.target.value as StudentSupportRequest['request_type']}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="Scholarship">Scholarship</option><option value="FeeConcession">Fee concession</option></select></label>
      <label className="text-sm font-medium">Academic year<input required pattern="20[0-9]{2}-20[0-9]{2}" maxLength={9} value={form.academic_year} onChange={e=>setForm(p=>({...p,academic_year:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="2026-2027"/></label>
      <label className="text-sm font-medium">Support requested (optional)<input maxLength={500} value={form.requested_support} onChange={e=>setForm(p=>({...p,requested_support:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="e.g. Merit-based support / partial concession"/></label>
      <label className="text-sm font-medium sm:col-span-2">Reason for application<textarea required minLength={10} maxLength={1200} rows={4} value={form.reason} onChange={e=>setForm(p=>({...p,reason:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Explain the circumstances and why school support is requested."/></label>
      <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!form.student_id||form.reason.trim().length<10||!/^(20\d{2})-(20\d{2})$/.test(form.academic_year)} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{saving?'Submitting...':'Submit application'}</button></div>
    </form>
    <div className="space-y-3"><h3 className="font-bold text-neutral-900">Application history</h3>{loading?<p className="text-sm text-neutral-500">Loading applications...</p>:visibleRows.length===0?<p className="rounded-xl border border-dashed bg-white p-6 text-center text-sm text-neutral-500">No scholarship or concession applications submitted yet.</p>:visibleRows.map(row=><article key={row.request_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.request_type==='FeeConcession'?'Fee concession':'Scholarship'} · {row.academic_year}</p><h4 className="mt-1 font-bold text-neutral-900">{row.student_name}</h4><p className="mt-1 text-sm text-neutral-700">{row.reason}</p>{row.requested_support&&<p className="mt-2 text-xs text-neutral-500">Requested support: {row.requested_support}</p>}</div><span className={'rounded-full px-3 py-1 text-xs font-bold '+statusTone[row.status]}>{row.status}</span></div>{row.review_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">School response: {row.review_note}</p>}{row.status==='Pending'&&<div className="mt-3 flex justify-end"><button type="button" disabled={actionId===row.request_id} onClick={()=>void withdraw(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>Withdraw</button></div>}</article>)}</div>
  </section>;
};
