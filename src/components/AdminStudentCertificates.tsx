import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Award, Printer, Search, UserRound, RefreshCw, FileText, CalendarDays, ShieldCheck, GraduationCap, AlertCircle, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';
import type { Student } from '../types';

type CertificateType = 'Bonafide' | 'Character' | 'Leaving';
interface AdminStudentCertificatesProps { students: Student[]; }

const labels: Record<CertificateType, string> = {
  Bonafide: 'Bonafide Certificate',
  Character: 'Character Certificate',
  Leaving: 'School Leaving Certificate',
};
const schoolToday = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const normalizedStatus = (student: Student) => String(student.academic_status || '').trim().toLowerCase();

export const AdminStudentCertificates: React.FC<AdminStudentCertificatesProps> = ({ students }) => {
  const { user } = useAuth();
  const [records, setRecords] = useState<Student[]>(students || []);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [studentId, setStudentId] = useState('');
  const [type, setType] = useState<CertificateType>('Bonafide');
  const [issueDate, setIssueDate] = useState(schoolToday());
  const [reference, setReference] = useState('');
  const [purpose, setPurpose] = useState('');
  const [conduct, setConduct] = useState('Good');
  const [leavingDate, setLeavingDate] = useState('');
  const [lastClass, setLastClass] = useState('');
  const [remarks, setRemarks] = useState('');
  const [signatory, setSignatory] = useState('Principal');

  useEffect(() => {
    if (Array.isArray(students) && students.length > 0) {
      setRecords(students);
      setLoadError('');
    }
  }, [students]);

  const eligible = useMemo(() => records.filter((student) => {
    const status = normalizedStatus(student);
    if (type === 'Bonafide') return status === 'active';
    if (type === 'Character') return status !== 'suspended';
    return status === 'inactive' || status === 'graduated';
  }), [records, type]);

  const visible = useMemo(() => eligible.filter((student) =>
    [student.full_name, student.father_name, student.admission_no, student.roll_no, student.class_name]
      .join(' ').toLowerCase().includes(query.trim().toLowerCase())
  ), [eligible, query]);
  const student = eligible.find((item) => item.id === studentId);

  useEffect(() => {
    if (eligible.some((item) => item.id === studentId)) return;
    setStudentId('');
    setLastClass('');
  }, [eligible, studentId]);

  useEffect(() => {
    setQuery('');
    setStudentId('');
    setType('Bonafide');
    setIssueDate(schoolToday());
    setReference('');
    setPurpose('');
    setConduct('Good');
    setLeavingDate('');
    setLastClass('');
    setRemarks('');
    setSignatory('Principal');
  }, [user?.id]);

  const refreshStudents = async () => {
    setRefreshing(true);
    setLoadError('');
    try {
      const latest = await api.getStudents();
      if (!Array.isArray(latest)) throw new Error('Student list response was not in the expected format.');
      setRecords(latest);
      setStudentId('');
      setQuery('');
      if (latest.length === 0) setLoadError('No student records were returned. Check Student Management to confirm that student records exist.');
    } catch (error: any) {
      setLoadError(error?.message || 'Could not load student records. Please retry or check your admin access.');
    } finally {
      setRefreshing(false);
    }
  };

  const printCertificate = () => {
    if (!student || !issueDate) return;
    if (issueDate > schoolToday()) {
      window.alert('Issue date cannot be in the future.');
      return;
    }
    if (type === 'Leaving' && (!lastClass.trim() || !leavingDate || leavingDate > issueDate)) {
      window.alert('Enter the last class attended and a valid leaving date that is not after the issue date.');
      return;
    }
    window.print();
  };

  const dateText = issueDate
    ? new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(issueDate + 'T12:00:00+05:00'))
    : '________________';
  const leavingDateText = leavingDate
    ? new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(leavingDate + 'T12:00:00+05:00'))
    : '________________';

  const fieldClass = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-sm text-slate-800 outline-none transition focus:border-indigo-500 focus:ring-4 focus:ring-indigo-500/10';
  const labelClass = 'mb-1.5 block text-xs font-semibold tracking-wide text-slate-600';

  return (
    <section className="certificate-workspace space-y-6">
      <header className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 p-6 text-white shadow-xl sm:p-8">
        <div className="absolute -right-12 -top-16 h-56 w-56 rounded-full bg-indigo-500/20 blur-3xl" />
        <div className="relative flex flex-col justify-between gap-5 sm:flex-row sm:items-center">
          <div className="max-w-2xl">
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[.16em] text-indigo-100">
              <ShieldCheck className="h-3.5 w-3.5" /> Office administration
            </div>
            <h2 className="flex items-center gap-3 text-2xl font-bold tracking-tight sm:text-3xl">
              <span className="rounded-2xl bg-white/10 p-2.5"><Award className="h-7 w-7" /></span>
              Student Certificate Generator
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-6 text-indigo-100/80">
              Create clean, print-ready student certificates with consistent school formatting and A4 page setup.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              {(['Bonafide', 'Character', 'Leaving'] as CertificateType[]).map((item) => (
                <span key={item} className="rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-xs text-white/90">{labels[item]}</span>
              ))}
            </div>
          </div>
          <div className="flex shrink-0 flex-col gap-2 sm:min-w-[190px]">
            <div className="rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur">
              <p className="text-xs text-indigo-100/70">Student records loaded</p>
              <p className="mt-1 text-3xl font-bold tabular-nums">{records.length}</p>
              <p className="mt-1 text-[11px] text-indigo-100/70">Available in this admin session</p>
            </div>
            <button type="button" onClick={refreshStudents} disabled={refreshing}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/20 bg-white px-4 py-3 text-sm font-bold text-indigo-950 transition hover:bg-indigo-50 disabled:cursor-wait disabled:opacity-70">
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Loading students…' : 'Reload student list'}
            </button>
          </div>
        </div>
      </header>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]">
        <div className="no-print space-y-5 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.16em] text-indigo-600">Certificate details</p>
              <h3 className="mt-1 text-lg font-bold text-slate-900">Prepare document</h3>
            </div>
            <span className="rounded-xl bg-indigo-50 p-3 text-indigo-700"><FileText className="h-5 w-5" /></span>
          </div>

          <div>
            <label className={labelClass}>Certificate type</label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {([
                { value: 'Bonafide', title: 'Bonafide', hint: 'Active students' },
                { value: 'Character', title: 'Character', hint: 'Non-suspended' },
                { value: 'Leaving', title: 'Leaving', hint: 'Inactive / graduated' },
              ] as const).map((option) => (
                <button key={option.value} type="button" onClick={() => setType(option.value)}
                  className={`rounded-xl border p-3 text-left transition ${type === option.value ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-500/10' : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'}`}>
                  <span className={`block text-sm font-bold ${type === option.value ? 'text-indigo-800' : 'text-slate-700'}`}>{option.title}</span>
                  <span className="mt-1 block text-[10px] text-slate-500">{option.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className={labelClass}>Find student</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
                <input value={query} onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search name, admission no., roll no. or class"
                  className={`${fieldClass} pl-10`} />
              </div>
            </div>
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label className={labelClass + ' mb-0'}>Select student</label>
                <span className="text-[11px] font-semibold text-slate-500">{visible.length} match{visible.length === 1 ? '' : 'es'}</span>
              </div>
              <select required value={studentId} onChange={(event) => {
                setStudentId(event.target.value);
                const selected = eligible.find((item) => item.id === event.target.value);
                if (selected) setLastClass(selected.class_name || '');
              }} className={fieldClass}>
                <option value="">Choose a student record…</option>
                {visible.map((item) => <option key={item.id} value={item.id}>
                  {item.full_name} · {item.admission_no || 'No admission no.'} · {item.class_name || 'Class not set'}
                </option>)}
              </select>
              {records.length === 0 ? (
                <div className="mt-2 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  Student records are not loaded yet. Use “Reload student list”. If it remains empty, check Student Management and admin API access.
                </div>
              ) : eligible.length === 0 ? (
                <p className="mt-2 rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">
                  No students match this certificate's eligibility rule. Bonafide requires Active, Character excludes Suspended, and Leaving requires Inactive or Graduated status.
                </p>
              ) : visible.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">No matching student. Try another name or admission number.</p>
              ) : null}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelClass}>Issue date</label>
              <div className="relative">
                <CalendarDays className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-400" />
                <input type="date" required max={schoolToday()} value={issueDate}
                  onChange={(event) => setIssueDate(event.target.value)} className={fieldClass + ' pl-10'} />
              </div>
            </div>
            <div>
              <label className={labelClass}>Reference number <span className="font-normal text-slate-400">(optional)</span></label>
              <input maxLength={80} value={reference} onChange={(event) => setReference(event.target.value)}
                className={fieldClass} placeholder="e.g. SSC/2026/001" />
            </div>
          </div>

          {type === 'Bonafide' && <div>
            <label className={labelClass}>Purpose <span className="font-normal text-slate-400">(optional · max 500 characters)</span></label>
            <textarea maxLength={500} rows={4} value={purpose} onChange={(event) => setPurpose(event.target.value)}
              className={fieldClass + ' resize-y'} placeholder="Enter the purpose for which this certificate is requested…" />
            <p className="mt-1 text-right text-[11px] text-slate-400">{purpose.length}/500</p>
          </div>}

          {type === 'Character' && <div>
            <label className={labelClass}>Conduct assessment</label>
            <select value={conduct} onChange={(event) => setConduct(event.target.value)} className={fieldClass}>
              <option>Excellent</option><option>Very Good</option><option>Good</option><option>Satisfactory</option>
            </select>
            <p className="mt-1.5 text-[11px] text-slate-500">Select only the assessment supported by the school's verified record.</p>
          </div>}

          {type === 'Leaving' && <>
            <div>
              <label className={labelClass}>Last class attended</label>
              <input maxLength={100} value={lastClass} onChange={(event) => setLastClass(event.target.value)}
                className={fieldClass} placeholder="e.g. Grade 10 – Section A" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass}>Leaving date</label>
                <input type="date" max={issueDate} value={leavingDate} onChange={(event) => setLeavingDate(event.target.value)} className={fieldClass} />
              </div>
              <div>
                <label className={labelClass}>Remarks <span className="font-normal text-slate-400">(optional)</span></label>
                <textarea maxLength={500} rows={2} value={remarks} onChange={(event) => setRemarks(event.target.value)}
                  className={fieldClass + ' resize-y'} placeholder="Additional verified remarks…" />
                <p className="mt-1 text-right text-[11px] text-slate-400">{remarks.length}/500</p>
              </div>
            </div>
          </>}

          <div>
            <label className={labelClass}>Authorized signatory title</label>
            <input maxLength={80} value={signatory} onChange={(event) => setSignatory(event.target.value)}
              className={fieldClass} placeholder="Principal / Headmaster" />
          </div>

          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-5 text-amber-950">
            <div className="flex items-center gap-2 font-bold"><ShieldCheck className="h-4 w-4" /> Review before issuing</div>
            <p className="mt-1">This tool prepares a print preview only. It does not save, sign or officially issue certificates. Verify all details and authorization before printing.</p>
          </div>

          <button type="button" onClick={printCertificate} disabled={!student || !issueDate}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-700 px-5 py-3.5 text-sm font-bold text-white shadow-lg shadow-indigo-700/15 transition hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-40">
            <Printer className="h-4 w-4" />Print certificate
          </button>
        </div>

        <div className="min-w-0 space-y-3">
          <div className="no-print flex items-center justify-between gap-3 px-1">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.16em] text-indigo-600">Live document</p>
              <h3 className="mt-1 text-lg font-bold text-slate-900">A4 certificate preview</h3>
            </div>
            <span className="rounded-full bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-700">Print-ready layout</span>
          </div>
          {!student ? (
            <div className="no-print flex min-h-[420px] flex-col items-center justify-center rounded-3xl border-2 border-dashed border-slate-200 bg-white p-8 text-center">
              <div className="rounded-2xl bg-indigo-50 p-4 text-indigo-600"><GraduationCap className="h-8 w-8" /></div>
              <h4 className="mt-4 text-lg font-bold text-slate-900">Your certificate preview will appear here</h4>
              <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">Load the student list and select a student to generate a live preview of the chosen certificate.</p>
              {loadError && <p className="mt-3 max-w-md text-xs text-amber-700">{loadError}</p>}
            </div>
          ) : (
            <article className="certificate-print mx-auto w-full max-w-[210mm] border border-slate-300 bg-white p-6 text-slate-900 shadow-xl sm:p-10">
              <div className="certificate-inner">
                <div className="text-center">
                  <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full border-2 border-indigo-900 text-indigo-900"><Award className="h-7 w-7" /></div>
                  <p className="text-xs font-extrabold uppercase tracking-[.25em] text-indigo-950">Shawan School & College</p>
                  <h3 className="mt-1 text-sm font-semibold text-slate-600">Paharpur, Dera Ismail Khan</h3>
                  <div className="mx-auto my-4 h-px w-3/4 bg-slate-300" />
                  <h1 className="text-xl font-extrabold uppercase tracking-[.12em] text-slate-950 sm:text-2xl">{labels[type]}</h1>
                  <p className="mt-1 text-[9px] font-semibold uppercase tracking-[.22em] text-slate-500">Official student record document</p>
                </div>
                <div className="mt-8 flex flex-wrap justify-between gap-2 border-y border-slate-200 py-3 text-xs">
                  <span><strong>Ref:</strong> {reference.trim() || '________________'}</span>
                  <span><strong>Date:</strong> {dateText}</span>
                </div>
                <div className="certificate-copy mt-8 space-y-4 text-justify text-sm leading-7">
                  {type === 'Bonafide' && <p>
                    This is to certify that <strong>{student.full_name}</strong>, son/daughter of <strong>{student.father_name}</strong>,
                    admission number <strong>{student.admission_no}</strong>, roll number <strong>{student.roll_no || '—'}</strong>,
                    is a student of this institution in class <strong>{student.class_name}{student.section ? ' (' + student.section + ')' : ''}</strong>.
                    {purpose.trim() ? ' This certificate is issued upon request for: ' + purpose.trim() + '.' : ' This certificate is issued upon request for official purposes.'}
                  </p>}
                  {type === 'Character' && <p>
                    This is to certify that <strong>{student.full_name}</strong>, son/daughter of <strong>{student.father_name}</strong>,
                    bearing admission number <strong>{student.admission_no}</strong>, {normalizedStatus(student) === 'active' ? 'is' : 'was'}
                    a student of Shawan School & College in class <strong>{student.class_name}</strong>. According to the assessment
                    entered by the school, the student's conduct is <strong>{conduct}</strong>. We wish the student success in future endeavors.
                  </p>}
                  {type === 'Leaving' && <>
                    <p>This is to certify that <strong>{student.full_name}</strong>, son/daughter of <strong>{student.father_name}</strong>,
                      bearing admission number <strong>{student.admission_no}</strong>, was enrolled at Shawan School & College.</p>
                    <p>Last class attended: <strong>{lastClass || '________________'}</strong>. Date of leaving: <strong>{leavingDateText}</strong>.</p>
                    {remarks.trim() && <p>Remarks: {remarks.trim()}</p>}
                    <p>This certificate is issued based on the information available in the school record.</p>
                  </>}
                </div>
                <div className="mt-16 flex justify-between gap-8 pt-4 text-center text-xs">
                  <div className="w-44 border-t border-slate-700 pt-2">School stamp</div>
                  <div className="w-52 border-t border-slate-700 pt-2">
                    <strong className="break-words">{signatory.trim() || 'Authorized Signatory'}</strong><br />Signature
                  </div>
                </div>
                <p className="mt-10 text-center text-[9px] text-slate-500">
                  Computer-generated preview · Verify and authorize before official use
                </p>
              </div>
            </article>
          )}
        </div>
      </div>

      <style>{`
        .certificate-copy, .certificate-print { overflow-wrap: anywhere; word-break: normal; }
        .certificate-copy p { break-inside: avoid; }
        @media print {
          @page { size: A4 portrait; margin: 7mm; }
          html, body { width: 100% !important; height: auto !important; margin: 0 !important; padding: 0 !important; background: #fff !important; }
          body * { visibility: hidden !important; }
          .certificate-print, .certificate-print * { visibility: visible !important; }
          .certificate-print {
            position: absolute !important; left: 0 !important; top: 0 !important;
            /* Zoom scales the complete certificate as a layout unit so it fits one A4 page. */
            zoom: 0.88 !important; width: 222.7mm !important; max-width: none !important;
            min-height: 0 !important; height: auto !important; box-sizing: border-box !important;
            margin: 0 !important; padding: 5mm !important; border: 1.5px double #555 !important;
            box-shadow: none !important; font-size: 9.5pt !important; line-height: 1.2 !important;
            break-inside: avoid !important; page-break-inside: avoid !important;
          }
          .certificate-print h1 { font-size: 15pt !important; }
          .certificate-print .certificate-inner { line-height: 1.2 !important; }
          .certificate-print .certificate-copy { margin-top: 4mm !important; font-size: 9pt !important; line-height: 1.2 !important; }
          .certificate-print .certificate-copy p { margin: 0 0 2mm !important; }
          .certificate-print .mt-8 { margin-top: 4mm !important; }
          .certificate-print .my-4 { margin-top: 2mm !important; margin-bottom: 2mm !important; }
          .certificate-print .mt-16 { margin-top: 7mm !important; }
          .certificate-print .mt-10 { margin-top: 3mm !important; }
          .certificate-print .py-3 { padding-top: 2mm !important; padding-bottom: 2mm !important; }
          .no-print { display: none !important; }
        }
      `}</style>
    </section>
  );
};
