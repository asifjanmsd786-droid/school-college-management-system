import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { CalendarClock, CheckCircle2, XCircle, Clock3, RefreshCw } from 'lucide-react';
import { api } from '../services/api';
import type { Student, ParentTeacherMeeting } from '../types';

type Props = { role: 'parent' | 'teacher'; students?: Student[] };
const today = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const statusStyle: Record<string,string> = { Requested:'bg-amber-50 text-amber-700', Approved:'bg-emerald-50 text-emerald-700', Rejected:'bg-rose-50 text-rose-700', Completed:'bg-blue-50 text-blue-700', Cancelled:'bg-neutral-100 text-neutral-600' };

export const MeetingScheduler: React.FC<Props> = ({ role, students = [] }) => {
  const {user}=useAuth();
  const [rows,setRows]=useState<ParentTeacherMeeting[]>([]);
  const [teachers,setTeachers]=useState<Array<{id:string;name:string;subject:string}>>([]);
  const [studentId,setStudentId]=useState('');
  const [teacherId,setTeacherId]=useState('');
  const [subject,setSubject]=useState('');
  const [date,setDate]=useState('');
  const [time,setTime]=useState('10:00');
  const [topic,setTopic]=useState('');
  const [message,setMessage]=useState('');
  const [response,setResponse]=useState<Record<string,string>>({});
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const loadVersion=useRef(0),teacherVersion=useRef(0);
  const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const data=role==='parent'?await api.getParentMeetings():await api.getTeacherMeetings();if(version===loadVersion.current)setRows(data.meetings||[]);}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load meetings.');}finally{if(version===loadVersion.current)setLoading(false);}},[role,user?.id]);
  const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
  useEffect(()=>{setRows([]);setTeachers([]);void load();return()=>{loadVersion.current+=1;teacherVersion.current+=1;};},[load,studentScopeKey]);
  useEffect(()=>{if(role!=='parent'||!studentId){setTeachers([]);setTeacherId('');setSubject('');teacherVersion.current+=1;return;}const version=++teacherVersion.current;setTeachers([]);api.getMeetingTeachers(studentId).then(r=>{if(version===teacherVersion.current){setTeachers(r.teachers||[]);setTeacherId('');setSubject('');}}).catch(e=>{if(version===teacherVersion.current)setError(e.message||'Unable to load assigned teachers.');});return()=>{teacherVersion.current+=1;};},[role,studentId]);
  useEffect(()=>{if(role!=='parent')return;if(students.some(student=>student.id===studentId))return;setStudentId(students[0]?.id||'');},[role,students,studentId]);
  const visibleRows=role==='parent'?rows.filter(row=>students.some(student=>student.id===row.student_id)):rows;
  const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.createParentMeeting({student_id:studentId,teacher_id:teacherId,subject,meeting_date:date,meeting_time:time,topic,parent_message:message});setNotice('Meeting request submitted. The teacher will review it.');setTopic('');setMessage('');await load();}catch(e:any){setError(e.message||'Unable to submit request.');}finally{setSaving(false);}};
  const update=async(id:string,status:'Approved'|'Rejected'|'Completed')=>{setSaving(true);setError('');try{await api.updateTeacherMeeting(id,status,response[id]||'');await load();}catch(e:any){setError(e.message||'Unable to update meeting.');}finally{setSaving(false);}};
  const cancel=async(id:string)=>{setSaving(true);setError('');try{await api.cancelParentMeeting(id);await load();}catch(e:any){setError(e.message||'Unable to cancel request.');}finally{setSaving(false);}};
  const selectedStudent=students.find(s=>s.id===studentId);
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-neutral-900 flex items-center gap-2"><CalendarClock className="h-5 w-5"/> Parent-Teacher Meetings</h2><p className="text-sm text-neutral-500 mt-1">{role==='parent'?'Request a meeting with a teacher assigned to your child.':'Review and manage meeting requests for your assigned classes.'}</p></div><button onClick={()=>void load()} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold"><RefreshCw className="h-4 w-4"/> Refresh</button></div>
    {error&&<div role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</div>}{notice&&<div role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</div>}
    {role==='parent'&&<form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2">
      <label className="text-sm font-medium">Child<select required value={studentId} onChange={e=>setStudentId(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select linked child</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
      <label className="text-sm font-medium">Assigned teacher<select required value={teacherId} onChange={e=>{setTeacherId(e.target.value);setSubject('');}} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select teacher</option>{teachers.map(t=><option key={t.id+'-'+t.subject} value={t.id}>{t.name} · {t.subject}</option>)}</select></label>
      <label className="text-sm font-medium">Subject<select required value={subject} onChange={e=>setSubject(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select subject</option>{Array.from(new Set(teachers.filter(t=>t.id===teacherId).map(t=>t.subject))).map(s=><option key={s} value={s}>{s}</option>)}</select></label>
      <label className="text-sm font-medium">Date<input required type="date" min={today()} value={date} onChange={e=>setDate(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium">Time<input required type="time" value={time} onChange={e=>setTime(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium sm:col-span-2">Meeting topic<input required maxLength={160} value={topic} onChange={e=>setTopic(e.target.value)} placeholder="e.g. Academic progress" className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-sm font-medium sm:col-span-2">Message (optional)<textarea maxLength={1200} value={message} onChange={e=>setMessage(e.target.value)} rows={3} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Add a short note for the teacher"/></label>
      <div className="sm:col-span-2 flex items-center justify-between gap-3"><span className="text-xs text-neutral-500">{selectedStudent?'Request for '+selectedStudent.full_name:'Select a linked child first.'}</span><button disabled={saving||!studentId||!teacherId||!subject} className="rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving?'Submitting...':'Request meeting'}</button></div>
    </form>}
    {loading?<div className="py-8 text-center text-sm text-neutral-500">Loading meeting requests...</div>:visibleRows.length===0?<div className="rounded-xl border border-dashed p-8 text-center text-sm text-neutral-500">No meeting requests yet.</div>:<div className="grid gap-3">{visibleRows.map(row=><article key={row.meeting_id} className="rounded-xl border bg-white p-4 space-y-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold text-neutral-900">{row.topic}</h3><p className="text-sm text-neutral-600">{row.student_name} · {row.class_name} {row.section} · {row.subject}</p><p className="mt-1 text-sm text-neutral-500">{role==='parent'?'Teacher: '+row.teacher_name:'Parent: '+row.parent_name}</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+(statusStyle[row.status]||'')}>{row.status}</span></div><div className="flex flex-wrap gap-4 text-sm text-neutral-600"><span className="inline-flex items-center gap-1"><CalendarClock className="h-4 w-4"/>{row.meeting_date}</span><span className="inline-flex items-center gap-1"><Clock3 className="h-4 w-4"/>{row.meeting_time}</span></div>{row.parent_message&&<p className="text-sm text-neutral-600">{row.parent_message}</p>}{row.teacher_response&&<p className="rounded-lg bg-neutral-50 p-3 text-sm">Teacher response: {row.teacher_response}</p>}
      {role==='parent'&&row.status==='Requested'&&<button disabled={saving} onClick={()=>cancel(row.meeting_id)} className="text-sm font-semibold text-rose-700">Cancel request</button>}
      {role==='teacher'&&(row.status==='Requested'||row.status==='Approved')&&<div className="space-y-2"><textarea value={response[row.meeting_id]??row.teacher_response??''} onChange={e=>setResponse(v=>({...v,[row.meeting_id]:e.target.value}))} rows={2} maxLength={1000} placeholder="Optional response to parent" className="w-full rounded-lg border p-2 text-sm"/><div className="flex flex-wrap gap-2">{row.status==='Requested'&&<><button disabled={saving} onClick={()=>update(row.meeting_id,'Approved')} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white"><CheckCircle2 className="mr-1 inline h-4 w-4"/>Approve</button><button disabled={saving} onClick={()=>update(row.meeting_id,'Rejected')} className="rounded-lg bg-rose-700 px-3 py-2 text-xs font-bold text-white"><XCircle className="mr-1 inline h-4 w-4"/>Reject</button></>}{row.status==='Approved'&&<button disabled={saving} onClick={()=>update(row.meeting_id,'Completed')} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white">Mark completed</button>}</div></div>}
    </article>)}</div>}
  </section>;
};
