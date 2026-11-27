import React,{useCallback,useEffect,useMemo,useState}from'react';
import{CalendarDays,Clock3,GraduationCap,Users,RefreshCw,Search,AlertCircle,Award}from'lucide-react';
import{api}from'../services/api';
import type{StaffWorkloadAnalytics}from'../types';

const initialRange=()=>{const end=new Date();const start=new Date(end.getTime()-29*86400000);return{start_date:start.toISOString().slice(0,10),end_date:end.toISOString().slice(0,10)};};
const number=(value:number)=>new Intl.NumberFormat('en-PK',{maximumFractionDigits:2}).format(value);
export const AdminStaffWorkloadAnalytics:React.FC=()=>{
 const[range,setRange]=useState(initialRange);const[data,setData]=useState<StaffWorkloadAnalytics|null>(null);const[loading,setLoading]=useState(true);const[error,setError]=useState('');const[search,setSearch]=useState('');
 const load=useCallback(async()=>{setLoading(true);setError('');try{const result=await api.getStaffWorkloadAnalytics(range);setData(result);}catch(err:any){setError(err?.message||'Unable to load staff analytics.');}finally{setLoading(false);}},[range.start_date,range.end_date]);
 useEffect(()=>{void load();},[load]);
 const rows=useMemo(()=>data?.rows.filter(row=>(row.teacher_name+' '+row.subject+' '+row.classes.join(' ')).toLowerCase().includes(search.toLowerCase()))||[],[data,search]);
 const summary=data?.summary;
 const metrics=[
  {label:'Active staff',value:summary?.active_staff??0,icon:Users},
  {label:'Currently on leave',value:summary?.on_leave_staff??0,icon:CalendarDays},
  {label:'Weekly timetable hours',value:number(summary?.total_weekly_timetable_hours??0),icon:Clock3},
  {label:'Approved leave days',value:summary?.approved_leave_days??0,icon:CalendarDays},
  {label:'Pending leave requests',value:summary?.pending_leave_requests??0,icon:AlertCircle},
  {label:'Completed training hours',value:number(summary?.completed_training_hours??0),icon:GraduationCap},
  {label:'Average latest review',value:summary?.average_latest_performance_score===null||summary?.average_latest_performance_score===undefined?'—':number(summary.average_latest_performance_score)+'/5',icon:Award},
 ];
 return <div className="space-y-5">
  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="text-2xl font-bold text-neutral-900">Staff Attendance & Workload Analytics</h2><p className="mt-1 text-xs text-neutral-500">A combined view of timetable allocation, leave, completed training and latest appraisals.</p></div><button onClick={()=>void load()} disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700"><RefreshCw className="h-4 w-4"/>Refresh</button></div>
  <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4 sm:flex-row sm:items-end"><label className="text-xs font-semibold text-neutral-700">From<input type="date" value={range.start_date} max={range.end_date} onChange={e=>setRange(v=>({...v,start_date:e.target.value}))} className="mt-1 block rounded-lg border border-neutral-200 p-2"/></label><label className="text-xs font-semibold text-neutral-700">To<input type="date" value={range.end_date} min={range.start_date} onChange={e=>setRange(v=>({...v,end_date:e.target.value}))} className="mt-1 block rounded-lg border border-neutral-200 p-2"/></label><p className="text-[11px] text-neutral-500">Leave and completed training use this date range. Timetable hours represent the weekly schedule.</p></div>
  {error&&<div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
  {loading?<div className="rounded-xl bg-white p-10 text-center text-sm text-neutral-500">Calculating staff analytics…</div>:<>
   <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{metrics.map(item=><div key={item.label} className="rounded-xl border border-neutral-200 bg-white p-4"><div className="flex items-center justify-between text-xs text-neutral-500"><span>{item.label}</span><item.icon className="h-4 w-4"/></div><p className="mt-3 text-2xl font-bold tabular-nums text-neutral-900">{item.value}</p></div>)}</div>
   <div className="flex flex-col gap-3 sm:flex-row"><div className="relative flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search teacher, subject or class" className="w-full rounded-lg border border-neutral-200 bg-white py-2 pl-9 pr-3 text-sm"/></div><span className="self-center text-xs text-neutral-500">{rows.length} staff records</span></div>
   <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white"><table className="min-w-[980px] w-full text-left text-xs"><thead className="bg-neutral-50 text-neutral-600"><tr>{['Teacher','Weekly hours','Sessions','Approved leave days','Pending leaves','Training hours','Latest review'].map(h=><th key={h} className="px-4 py-3 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-neutral-100">{rows.map(row=><tr key={row.teacher_id}><td className="px-4 py-3"><p className="font-semibold text-neutral-900">{row.teacher_name}</p><p className="text-neutral-500">{row.subject} · {row.status}</p></td><td className="px-4 py-3 tabular-nums">{number(row.weekly_timetable_hours)}</td><td className="px-4 py-3 tabular-nums">{row.weekly_timetable_sessions}</td><td className="px-4 py-3 tabular-nums">{row.approved_leave_days}</td><td className="px-4 py-3 tabular-nums">{row.pending_leave_requests}</td><td className="px-4 py-3 tabular-nums">{number(row.completed_training_hours)}</td><td className="px-4 py-3">{row.latest_performance_score===null?'No review':number(row.latest_performance_score)+'/5'}<p className="text-[10px] text-neutral-500">{row.latest_review_period}</p></td></tr>)}</tbody></table>{rows.length===0&&<p className="p-8 text-center text-sm text-neutral-500">No staff records match this search.</p>}</div>
   <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><p className="flex items-center gap-2 font-semibold"><AlertCircle className="h-4 w-4"/>Attendance data limitation</p><p className="mt-1">Daily teacher attendance is not currently recorded in a dedicated teacher-attendance collection. This report therefore shows approved leave days and timetable workload, not a fabricated teacher attendance percentage. A separate verified teacher check-in/check-out workflow is needed to report attendance accurately.</p></div>
  </>}
 </div>;
};
