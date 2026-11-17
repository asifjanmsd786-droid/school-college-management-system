import React, { useMemo, useState } from 'react';
import { Printer, Users, Search, CheckSquare, Square } from 'lucide-react';
import type { Exam, Student } from '../types';

interface AdminExamAdmitCardsProps {
  exams: Exam[];
  students: Student[];
}

export const AdminExamAdmitCards: React.FC<AdminExamAdmitCardsProps> = ({ exams, students }) => {
  const [examId, setExamId] = useState('');
  const [className, setClassName] = useState('All Classes');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const selectedExam = exams.find(exam => exam.id === examId);
  const classes = useMemo(() => Array.from(new Set(students.filter(s => s.academic_status === 'Active').map(s => s.class_name).filter(Boolean))).sort(), [students]);
  const eligibleStudents = useMemo(() => students.filter(student => {
    if (student.academic_status !== 'Active') return false;
    if (className !== 'All Classes' && student.class_name !== className) return false;
    const q = search.trim().toLowerCase();
    return !q || [student.full_name, student.father_name, student.admission_no, student.roll_no].some(value => String(value || '').toLowerCase().includes(q));
  }), [students, className, search]);
  const selectedStudents = eligibleStudents.filter(student => selectedIds.includes(student.id));
  const allVisibleSelected = eligibleStudents.length > 0 && eligibleStudents.every(student => selectedIds.includes(student.id));

  const toggleStudent = (id: string) => setSelectedIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  const toggleVisible = () => setSelectedIds(current => allVisibleSelected
    ? current.filter(id => !eligibleStudents.some(student => student.id === id))
    : Array.from(new Set([...current, ...eligibleStudents.map(student => student.id)])));

  const changeExam = (value: string) => { setExamId(value); setSelectedIds([]); };
  const changeClass = (value: string) => { setClassName(value); setSelectedIds([]); };

  return (
    <section className="space-y-5">
      <div className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 space-y-4">
        <div>
          <h3 className="text-base font-bold text-neutral-900">Exam Admit Card Generator</h3>
          <p className="mt-1 text-xs text-neutral-500">Generate printable admit cards for active students. Select one student or prepare a class batch.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="text-xs font-semibold text-neutral-700">Examination
            <select value={examId} onChange={event => changeExam(event.target.value)} className="mt-1 block w-full rounded-xl border border-neutral-300 bg-white p-2.5 text-sm">
              <option value="">Select examination</option>
              {exams.map(exam => <option key={exam.id} value={exam.id}>{exam.title} · {exam.academic_year}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-neutral-700">Class
            <select value={className} onChange={event => changeClass(event.target.value)} className="mt-1 block w-full rounded-xl border border-neutral-300 bg-white p-2.5 text-sm">
              <option value="All Classes">All Classes</option>
              {classes.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-neutral-700">Search student
            <span className="relative mt-1 block"><Search className="absolute left-3 top-3 h-4 w-4 text-neutral-400" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, roll or admission no." className="w-full rounded-xl border border-neutral-300 py-2.5 pl-9 pr-3 text-sm font-normal" /></span>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 pt-3">
          <div className="text-xs text-neutral-600"><strong>{eligibleStudents.length}</strong> active students · <strong>{selectedIds.length}</strong> selected</div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={toggleVisible} disabled={!eligibleStudents.length} className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-semibold disabled:opacity-40">
              {allVisibleSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />} {allVisibleSelected ? 'Clear visible' : 'Select visible'}
            </button>
            <button type="button" onClick={() => window.print()} disabled={!selectedExam || selectedStudents.length === 0} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-40">
              <Printer className="h-4 w-4" /> Print {selectedStudents.length || ''} Admit Card{selectedStudents.length === 1 ? '' : 's'}
            </button>
          </div>
        </div>
        {!selectedExam && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">Select an examination before preparing admit cards.</p>}
        {selectedExam && eligibleStudents.length === 0 && <p className="rounded-lg bg-neutral-50 p-4 text-center text-xs text-neutral-500">No active students match this class or search.</p>}
        {eligibleStudents.length > 0 && <div className="max-h-72 overflow-y-auto divide-y divide-neutral-100 rounded-xl border border-neutral-200">
          {eligibleStudents.map(student => <label key={student.id} className="flex cursor-pointer items-center gap-3 p-3 hover:bg-neutral-50">
            <input type="checkbox" checked={selectedIds.includes(student.id)} onChange={() => toggleStudent(student.id)} className="h-4 w-4 accent-emerald-800" />
            <span className="min-w-0 flex-1"><strong className="block truncate text-xs text-neutral-900">{student.full_name}</strong><span className="text-[11px] text-neutral-500">Class {student.class_name} · Roll {student.roll_no || '—'} · Adm {student.admission_no}</span></span>
          </label>)}
        </div>}
      </div>

      {selectedExam && selectedStudents.length > 0 && <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-neutral-600"><Users className="h-4 w-4" /> Print preview · {selectedStudents.length} card(s)</div>
        <div id="exam-admit-card-print-area" className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {selectedStudents.map(student => <article key={student.id} className="exam-admit-card break-inside-avoid rounded-xl border-2 border-emerald-900 bg-white p-5 text-neutral-900">
            <div className="flex items-start justify-between gap-3 border-b-2 border-emerald-900 pb-3">
              <div><h4 className="text-sm font-extrabold tracking-wide">SHAWAN SCHOOL &amp; COLLEGE</h4><p className="mt-1 text-[10px] text-neutral-600">Paharpur, Dera Ismail Khan, KP, Pakistan</p></div>
              <span className="rounded border border-emerald-900 px-2 py-1 text-[9px] font-bold text-emerald-900">EXAM ADMIT CARD</span>
            </div>
            <div className="py-3 text-center"><h5 className="text-base font-bold">{selectedExam.title}</h5><p className="text-xs text-neutral-600">{selectedExam.term} · {selectedExam.academic_year}</p></div>
            <div className="grid grid-cols-[1fr_76px] gap-3">
              <dl className="space-y-2 text-xs">
                <div><dt className="text-[9px] uppercase text-neutral-500">Student Name</dt><dd className="font-bold">{student.full_name}</dd></div>
                <div><dt className="text-[9px] uppercase text-neutral-500">Father / Guardian</dt><dd className="font-semibold">{student.father_name || 'Not recorded'}</dd></div>
                <div className="grid grid-cols-2 gap-2"><div><dt className="text-[9px] uppercase text-neutral-500">Class / Section</dt><dd className="font-semibold">{student.class_name} / {student.section || '—'}</dd></div><div><dt className="text-[9px] uppercase text-neutral-500">Roll Number</dt><dd className="font-mono font-bold">{student.roll_no || '—'}</dd></div></div>
                <div><dt className="text-[9px] uppercase text-neutral-500">Admission Number</dt><dd className="font-mono font-bold">{student.admission_no}</dd></div>
              </dl>
              <div className="flex h-[76px] items-center justify-center border border-dashed border-neutral-300 text-[9px] text-neutral-400">Photo</div>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-neutral-300 pt-3 text-[10px]"><div><span className="block text-neutral-500">Exam Period</span><strong>{selectedExam.start_date}{selectedExam.end_date ? ' to ' + selectedExam.end_date : ''}</strong></div><div><span className="block text-neutral-500">Exam Status</span><strong>{selectedExam.status || 'Scheduled'}</strong></div></div>
            <p className="mt-3 text-[9px] text-neutral-600">Bring this card to the examination hall. Follow the timetable and instructions issued by the school.</p>
            <div className="mt-7 flex justify-between text-[9px]"><span className="border-t border-neutral-500 pt-1">Student Signature</span><span className="border-t border-neutral-500 pt-1">Controller of Examinations</span></div>
          </article>)}
        </div>
      </div>}
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          body * { visibility: hidden !important; }
          #exam-admit-card-print-area, #exam-admit-card-print-area * { visibility: visible !important; }
          #exam-admit-card-print-area { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; display: grid !important; grid-template-columns: 1fr 1fr !important; gap: 8mm !important; }
          .exam-admit-card { border: 1.5px solid #064e3b !important; box-shadow: none !important; page-break-inside: avoid !important; }
        }
      `}</style>
    </section>
  );
};
