import React,{useCallback,useEffect,useRef,useState}from'react';
import{Phone,RefreshCw,Send,ShieldCheck,X}from'lucide-react';
import{api}from'../services/api';
import type{Student,StudentPickupContact}from'../types';

type Props={students:Student[];role:'student'|'parent'};
const tone:Record<StudentPickupContact['status'],string>={Pending:'bg-amber-50 text-amber-800',Approved:'bg-emerald-50 text-emerald-800',Rejected:'bg-rose-50 text-rose-800',Revoked:'bg-neutral-100 text-neutral-600'};
export const PickupContactsPanel:React.FC<Props>=({students,role})=>{
 const[rows,setRows]=useState<StudentPickupContact[]>([]);
 const[form,setForm]=useState({student_id:students[0]?.id||'',contact_name:'',relationship:'',phone:'',note:''});
 const[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[actionId,setActionId]=useState<string|null>(null);
 const[error,setError]=useState(''),[notice,setNotice]=useState('');
 const loadVersion=useRef(0);
 const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const r=await api.getMyPickupContacts();if(version===loadVersion.current)setRows(r.contacts||[]);}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load pickup contacts.');}finally{if(version===loadVersion.current)setLoading(false);}},[]);
 const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
 useEffect(()=>{setRows([]);setError('');if(!students.length){loadVersion.current+=1;setLoading(false);return;}void load();return()=>{loadVersion.current+=1;};},[load,studentScopeKey]);
 useEffect(()=>{if(students.some(student=>student.id===form.student_id))return;setForm(p=>({...p,student_id:students[0]?.id||''}));},[students,form.student_id]);
 const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
 const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.createPickupContact(form);setForm(p=>({...p,contact_name:'',relationship:'',phone:'',note:''}));setNotice('Pickup contact submitted for school verification.');await load();}catch(e:any){setError(e.message||'Unable to submit pickup contact.');}finally{setSaving(false);}};
 const revoke=async(row:StudentPickupContact)=>{setActionId(row.contact_id);setError('');setNotice('');try{await api.revokePickupContact(row.contact_id);setNotice('Pickup contact revoked.');await load();}catch(e:any){setError(e.message||'Unable to revoke contact.');}finally{setActionId(null);}};
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><ShieldCheck className="h-5 w-5"/> Authorized Pickup Contacts</h2><p className="mt-1 text-sm text-neutral-500">{role==='parent'?'Add trusted adults who are allowed to pick up your child. Contacts require school approval.':'View the school-approved adults authorized to pick you up.'}</p></div><button type="button" onClick={()=>void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  {role==='parent'&&<form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2"><div className="sm:col-span-2"><h3 className="font-bold text-neutral-900">Add a pickup person</h3><p className="mt-1 text-xs text-neutral-500">Only name, relationship and phone are collected. Do not enter CNIC or other identity numbers here.</p></div>
   <label className="text-sm font-medium">Child<select required value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select child</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
   <label className="text-sm font-medium">Pickup person's name<input required minLength={2} maxLength={120} value={form.contact_name} onChange={e=>setForm(p=>({...p,contact_name:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"/></label>
   <label className="text-sm font-medium">Relationship to child<input required minLength={2} maxLength={60} value={form.relationship} onChange={e=>setForm(p=>({...p,relationship:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="e.g. Uncle, Aunt, Grandparent"/></label>
   <label className="text-sm font-medium">Mobile number<input required type="tel" maxLength={16} value={form.phone} onChange={e=>setForm(p=>({...p,phone:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="03XXXXXXXXX or +923XXXXXXXXX"/></label>
   <label className="text-sm font-medium sm:col-span-2">Optional note<input maxLength={300} value={form.note} onChange={e=>setForm(p=>({...p,note:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Any useful context for school staff"/></label>
   <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!form.student_id||form.contact_name.trim().length<2||form.relationship.trim().length<2||!/^(?:03\d{9}|\+923\d{9})$/.test(form.phone.replace(/[\s()-]/g,''))} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{saving?'Submitting...':'Submit for approval'}</button></div>
  </form>}
  {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading pickup contacts...</p>:visibleRows.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">{role==='parent'?'No pickup contacts have been added yet.':'No approved pickup contacts are currently available.'}</p>:<div className="space-y-3">{visibleRows.map(row=><article key={row.contact_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.student_name} · {row.class_name} {row.section}</p><h3 className="mt-1 font-bold text-neutral-900">{row.contact_name}</h3><p className="mt-1 text-sm text-neutral-600">{row.relationship} · {row.phone}</p>{row.note&&<p className="mt-2 text-sm text-neutral-600">{row.note}</p>}</div><span className={'rounded-full px-3 py-1 text-xs font-bold '+tone[row.status]}>{row.status}</span></div>
   {role==='parent'&&row.review_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">School note: {row.review_note}</p>}
   {role==='parent'&&['Pending','Approved'].includes(row.status)&&<div className="mt-3 flex justify-end"><button type="button" disabled={actionId===row.contact_id} onClick={()=>void revoke(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>Revoke access</button></div>}
  </article>)}</div>}
 </section>;
};
