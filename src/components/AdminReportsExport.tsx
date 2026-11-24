import React, { useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Download, FileSpreadsheet, Search } from 'lucide-react';
import type { AttendanceRecord, FeeRecord, ResultRecord, Student } from '../types';

type ReportKey = 'students' | 'fees' | 'attendance' | 'results';
interface Props { students: Student[]; fees: FeeRecord[]; attendance: AttendanceRecord[]; results: ResultRecord[]; }
const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  // Spreadsheet applications may execute untrusted text beginning with formula
  // operators, including when whitespace/control characters precede the operator.
  // Keep numeric values numeric, but force suspicious strings to text.
  const safeText = typeof value === 'string' && /^[\s\x00-\x20]*[=+\-@]/.test(text)
    ? `'${text}`
    : text;
  return '"' + safeText.replace(/"/g, '""') + '"';
};
const downloadCsv = (filename: string, headers: string[], rows: unknown[][]) => {
  const csv = [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
export const AdminReportsExport: React.FC<Props> = ({ students, fees, attendance, results }) => {
  const {user}=useAuth();
  const [report, setReport] = useState<ReportKey>('students');
  const [query, setQuery] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const classes = useMemo(() => Array.from(new Set(students.map(s => s.class_name).filter(Boolean))).sort(), [students]);
  const filteredStudents = useMemo(() => students.filter(s => (classFilter === 'all' || s.class_name === classFilter) && [s.full_name, s.father_name, s.admission_no, s.roll_no].some(v => String(v || '').toLowerCase().includes(query.toLowerCase()))), [students, classFilter, query]);
  const filteredFees = useMemo(() => fees.filter(f => (classFilter === 'all' || f.class_name === classFilter) && [f.student_name, f.fee_month, f.status].some(v => String(v || '').toLowerCase().includes(query.toLowerCase()))), [fees, classFilter, query]);
  const filteredAttendance = useMemo(() => attendance.filter(a => (classFilter === 'all' || a.class_name === classFilter) && [a.student_name, a.date, a.status].some(v => String(v || '').toLowerCase().includes(query.toLowerCase()))), [attendance, classFilter, query]);
  const filteredResults = useMemo(() => results.filter(r => (classFilter === 'all' || r.class_name === classFilter) && [r.student_name, r.exam_title, r.overall_grade].some(v => String(v || '').toLowerCase().includes(query.toLowerCase()))), [results, classFilter, query]);
  const count = report === 'students' ? filteredStudents.length : report === 'fees' ? filteredFees.length : report === 'attendance' ? filteredAttendance.length : filteredResults.length;
  const exportReport = () => {
    const stamp = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    if (report === 'students') downloadCsv('students-' + stamp + '.csv', ['Admission No','Student Name','Father Name','Class','Section','Roll No','Contact','Academic Status'], filteredStudents.map(s => [s.admission_no,s.full_name,s.father_name,s.class_name,s.section,s.roll_no,s.contact_no,s.academic_status]));
    if (report === 'fees') downloadCsv('fees-' + stamp + '.csv', ['Student','Class','Month','Year','Total','Paid','Pending','Due Date','Status'], filteredFees.map(f => [f.student_name,f.class_name,f.fee_month,f.year,f.total_amount,f.paid_amount,f.pending_amount,f.due_date,f.status]));
    if (report === 'attendance') downloadCsv('attendance-' + stamp + '.csv', ['Student','Class','Section','Date','Status','Remarks'], filteredAttendance.map(a => [a.student_name,a.class_name,a.section,a.date,a.status,a.remarks]));
    if (report === 'results') downloadCsv('results-' + stamp + '.csv', ['Student','Exam','Class','Section','Total Marks','Obtained Marks','Percentage','Grade','Published'], filteredResults.map(r => [r.student_name,r.exam_title,r.class_name,r.section,r.total_marks,r.obtained_marks,r.percentage,r.overall_grade,r.published ? 'Yes' : 'No']));
  };
  const labels: Record<ReportKey,string> = { students:'Student Directory', fees:'Fee Records', attendance:'Attendance Register', results:'Exam Results' };
  if(user?.role!=='admin'&&user?.role!=='super_admin')return <section role="alert" className="rounded-xl border bg-white p-6 text-sm text-neutral-600">You do not have permission to export school reports.</section>;
  return <section className="space-y-6">
    <div><h2 className="text-2xl font-bold text-neutral-900">Reports Export Center</h2><p className="mt-1 text-sm text-neutral-500">Filter existing school records and export a CSV spreadsheet. No records are changed.</p></div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">{(Object.keys(labels) as ReportKey[]).map(key => <button key={key} type="button" onClick={() => setReport(key)} className={'rounded-xl border p-4 text-left transition ' + (report === key ? 'border-blue-600 bg-blue-50 text-blue-900' : 'border-neutral-200 bg-white hover:border-neutral-300')}><FileSpreadsheet className="mb-2 h-5 w-5" /><span className="text-sm font-semibold">{labels[key]}</span></button>)}</div>
    <div className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row gap-3"><label className="relative flex-1"><Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search records..." className="w-full rounded-lg border border-neutral-300 py-2.5 pl-9 pr-3 text-sm" /></label><select value={classFilter} onChange={e => setClassFilter(e.target.value)} className="rounded-lg border border-neutral-300 px-3 py-2.5 text-sm"><option value="all">All classes</option>{classes.map(c => <option key={c} value={c}>{c}</option>)}</select></div>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-neutral-100 pt-4"><div><p className="font-semibold text-neutral-900">{labels[report]}</p><p className="text-sm text-neutral-500">{count} matching records · CSV format</p></div><button type="button" onClick={exportReport} disabled={!count} className="inline-flex items-center justify-center gap-2 rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40"><Download className="h-4 w-4" /> Export CSV</button></div>
      <p className="text-xs text-neutral-500">Exports only the records currently available to this admin dashboard and matching the selected filters. Review the downloaded file before sharing it.</p>
    </div>
  </section>;
};
