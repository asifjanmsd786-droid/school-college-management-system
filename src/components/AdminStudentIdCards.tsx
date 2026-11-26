import React, { useEffect, useMemo, useState } from 'react';
import { IdCard, Printer, Search, UserRound } from 'lucide-react';
import type { Student } from '../types';
import { useAuth } from '../context/AuthContext';

interface AdminStudentIdCardsProps { students: Student[]; }

export const AdminStudentIdCards: React.FC<AdminStudentIdCardsProps> = ({ students }) => {
  const {user}=useAuth();
  const [query,setQuery]=useState('');
  const [classFilter,setClassFilter]=useState('All');
  const [selected,setSelected]=useState<string[]>([]);
  const activeStudents=useMemo(()=>students.filter(s=>s.academic_status==='Active'),[students]);
  const classes=useMemo(()=>Array.from(new Set(activeStudents.map(s=>s.class_name).filter(Boolean))).sort(),[activeStudents]);
  const visible=useMemo(()=>activeStudents.filter(s=>(classFilter==='All'||s.class_name===classFilter)&&[s.full_name,s.father_name,s.admission_no,s.roll_no,s.class_name,s.section].join(' ').toLowerCase().includes(query.toLowerCase())),[activeStudents,classFilter,query]);
  const selectedStudents=useMemo(()=>activeStudents.filter(s=>selected.includes(s.id)),[activeStudents,selected]);
  useEffect(()=>{const activeIds=new Set(activeStudents.map(student=>student.id));setSelected(current=>current.filter(id=>activeIds.has(id)));},[activeStudents]);
  useEffect(()=>{setQuery('');setClassFilter('All');setSelected([]);},[user?.id]);
  const toggle=(id:string)=>setSelected(current=>current.includes(id)?current.filter(x=>x!==id):[...current,id]);
  const selectVisible=()=>setSelected(current=>Array.from(new Set([...current,...visible.map(s=>s.id)])));
  const print=()=>{if(!selectedStudents.length)return;window.print();};
  return <section className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="text-xl font-bold text-neutral-900">Student ID Card Generator</h2><p className="mt-1 text-sm text-neutral-500">Select active students, preview their school identity cards and print a batch.</p></div>
      <button type="button" onClick={print} disabled={!selectedStudents.length} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40"><Printer className="h-4 w-4"/>Print {selectedStudents.length||''} ID card{selectedStudents.length===1?'':'s'}</button>
    </div>
    <div className="no-print flex flex-wrap items-center gap-3">
      <div className="relative min-w-56 flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search name, admission or roll number" className="w-full rounded-lg border bg-white py-2 pl-9 pr-3 text-sm"/></div>
      <select value={classFilter} onChange={e=>setClassFilter(e.target.value)} className="rounded-lg border bg-white px-3 py-2 text-sm"><option value="All">All classes</option>{classes.map(c=><option key={c} value={c}>{c}</option>)}</select>
      <button type="button" onClick={selectVisible} className="rounded-lg border bg-white px-3 py-2 text-sm font-semibold">Select visible</button>
      <button type="button" onClick={()=>setSelected([])} className="rounded-lg border bg-white px-3 py-2 text-sm font-semibold">Clear selection</button>
    </div>
    <div className="no-print rounded-xl border bg-white p-3">
      <div className="mb-2 flex items-center justify-between"><p className="text-sm font-semibold text-neutral-800">Active students ({visible.length})</p><p className="text-xs text-neutral-500">{selected.length} selected</p></div>
      {visible.length===0?<p className="py-6 text-center text-sm text-neutral-500">No active students match this search.</p>:<div className="max-h-72 divide-y overflow-y-auto">{visible.map(student=><label key={student.id} className="flex cursor-pointer items-center gap-3 py-2.5"><input type="checkbox" checked={selected.includes(student.id)} onChange={()=>toggle(student.id)} className="h-4 w-4 rounded border-neutral-300"/><span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-neutral-800">{student.full_name}</span><span className="block text-xs text-neutral-500">Adm: {student.admission_no} · Roll: {student.roll_no} · {student.class_name} {student.section}</span></span></label>)}</div>}
    </div>
    {selectedStudents.length===0?<div className="no-print rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500"><IdCard className="mx-auto mb-2 h-7 w-7"/>Select one or more active students to preview their ID cards.</div>:<div className="id-card-print-grid grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{selectedStudents.map(student=><article key={student.id} className="student-id-card overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
      <div className="flex items-center gap-2 bg-emerald-950 px-4 py-3 text-white"><div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15"><IdCard className="h-5 w-5"/></div><div><p className="text-sm font-extrabold tracking-wide">SHAWAN SCHOOL & COLLEGE</p><p className="text-[9px] uppercase tracking-[.2em] text-emerald-100">Student identity card</p></div></div>
      <div className="flex gap-3 p-4"><div className="flex h-20 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-neutral-50">{student.profile_image?<img src={student.profile_image} alt={student.full_name} className="h-full w-full object-cover"/>:<UserRound className="h-8 w-8 text-neutral-300"/>}</div><div className="min-w-0 flex-1"><p className="break-words text-base font-extrabold text-neutral-900">{student.full_name}</p><p className="mt-1 text-xs text-neutral-600">S/O {student.father_name}</p><div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]"><span className="text-neutral-500">Admission No.</span><strong>{student.admission_no}</strong><span className="text-neutral-500">Roll No.</span><strong>{student.roll_no}</strong><span className="text-neutral-500">Class / Section</span><strong>{student.class_name} / {student.section||'—'}</strong></div></div></div>
      <div className="flex items-center justify-between border-t bg-neutral-50 px-4 py-2 text-[9px] text-neutral-600"><span>Keep this card with you at school</span><span className="font-bold tracking-wider">ACADEMIC ID</span></div>
    </article>)}</div>}
    <style>{`
      @media print {
        @page { size: A4; margin: 12mm; }
        body * { visibility: hidden !important; }
        .id-card-print-grid, .id-card-print-grid * { visibility: visible !important; }
        .id-card-print-grid { position: absolute; left: 0; top: 0; width: 100%; display: grid !important; grid-template-columns: repeat(2,85.6mm) !important; justify-content: start !important; align-content: start !important; gap: 6mm !important; }
        .student-id-card { box-sizing: border-box !important; width: 85.6mm !important; height: 54mm !important; min-height: 54mm !important; max-height: 54mm !important; overflow: hidden !important; break-inside: avoid; page-break-inside: avoid; box-shadow: none !important; border: 1px solid #555 !important; }
        .no-print { display: none !important; }
      }
    `}</style>
  </section>;
};
