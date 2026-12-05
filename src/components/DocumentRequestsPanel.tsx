import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, RefreshCw, Send, X } from 'lucide-react';
import { api } from '../services/api';
import type { Student, StudentDocumentRequest } from '../types';

type Props = { students: Student[] };
const types: StudentDocumentRequest['document_type'][] = ['Bonafide Certificate','Character Certificate','Fee Certificate','Academic Transcript','Transfer Certificate','Other'];
const statusClass: Record<string,string> = { Pending:'bg-amber-50 text-amber-700', Approved:'bg-blue-50 text-blue-700', Rejected:'bg-rose-50 text-rose-700', Ready:'bg-emerald-50 text-emerald-700', Issued:'bg-neutral-100 text-neutral-700', Cancelled:'bg-neutral-100 text-neutral-500' };

export const DocumentRequestsPanel: React.FC<Props> = ({ students }) => {
  const [rows,setRows]=useState<StudentDocumentRequest[]>([]);
  const [studentId,setStudentId]=useState(students[0]?.id || '');
  const [documentType,setDocumentType]=useState<StudentDocumentRequest['document_type']>('Bonafide Certificate');
  const [purpose,setPurpose]=useState('');
  const [copies,setCopies]=useState(1);
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const loadVersion=useRef(0);
  const load=useCallback(async(targetPage:number=1)=>{const version=++loadVersion.current;setLoading(true);setError('');try{const result=await api.getMyDocumentRequests({page:targetPage,limit:20});if(version===loadVersion.current){setRows(result.requests||[]);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));}}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load document requests.');}finally{if(version===loadVersion.current)setLoading(false);}},[]);
  const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
  useEffect(()=>{setRows([]);setError('');setPage(1);setTotal(0);setHasMore(false);if(!students.length){loadVersion.current+=1;setLoading(false);return;}void load(1);return()=>{loadVersion.current+=1;};},[load,studentScopeKey]);
  useEffect(()=>{if(students.some(student=>student.id===studentId))return;setStudentId(students[0]?.id||'');},[students,studentId]);
  const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
  const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.createDocumentRequest({student_id:studentId,document_type:documentType,purpose,copies});setPurpose('');setCopies(1);setNotice('Your document request has been submitted for school review.');await load(1);}catch(e:any){setError(e.message||'Unable to submit document request.');}finally{setSaving(false);}};
  const cancelRequest=async(row:StudentDocumentRequest)=>{if(!window.confirm('Cancel your pending '+row.document_type+' request for '+row.student_name+'?'))return;setSaving(true);setError('');setNotice('');try{await api.cancelMyDocumentRequest(row.request_id);setNotice('Pending request cancelled.');await load(page);}catch(e:any){setError(e.message||'Unable to cancel request.');}finally{setSaving(false);}};
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><FileText className="h-5 w-5"/> Document Requests</h2><p className="mt-1 text-sm text-neutral-500">Request official school certificates and track their progress.</p></div><button type="button" onClick={()=>void load(page)} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold"><RefreshCw className="h-4 w-4"/>Refresh</button></div>
    {error&&<div role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}{notice&&<div role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</div>}
    {students.length===0 ? <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">No active linked student profile is available for document requests. Please contact the school office to confirm the student account or parent-child link.</div> : <form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2">
      <label className="text-sm font-medium">Student<select required value={studentId} onChange={e=>setStudentId(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
      <label className="text-sm font-medium">Document type<select value={documentType} onChange={e=>setDocumentType(e.target.value as typeof documentType)} className="mt-1 w-full rounded-lg border p-2.5">{types.map(t=><option key={t}>{t}</option>)}</select></label>
      <label className="text-sm font-medium">Number of copies<input type="number" min={1} max={5} value={copies} onChange={e=>setCopies(Number(e.target.value))} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium sm:col-span-2">Purpose<textarea required minLength={5} maxLength={800} rows={3} value={purpose} onChange={e=>setPurpose(e.target.value)} placeholder="Explain why you need this document" className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!studentId||purpose.trim().length<5} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{saving?'Submitting...':'Submit request'}</button></div>
    </form>}
    <div className="space-y-3"><h3 className="font-bold text-neutral-900">Request history</h3>{loading?<p className="text-sm text-neutral-500">Loading requests...</p>:visibleRows.length===0?<p className="rounded-xl border border-dashed p-6 text-center text-sm text-neutral-500">You have not submitted any document requests.</p>:visibleRows.map(row=><article key={row.request_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><h4 className="font-bold text-neutral-900">{row.document_type}</h4><p className="text-sm text-neutral-600">{row.student_name} · {row.class_name} {row.section} · {row.copies} copy/copies</p><p className="mt-1 text-xs text-neutral-500">Purpose: {row.purpose}</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+(statusClass[row.status]||'')}>{row.status}</span></div>{row.admin_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-700">School note: {row.admin_note}</p>}{row.status==='Pending'&&<div className="mt-3 flex justify-end"><button type="button" disabled={saving} onClick={()=>void cancelRequest(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-40"><X className="h-3.5 w-3.5"/>Cancel pending request</button></div>}</article>)}</div>
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>void load(page-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>void load(page+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
  </section>;
};
