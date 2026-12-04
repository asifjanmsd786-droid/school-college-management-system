import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Award, Printer, Search, UserRound } from 'lucide-react';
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

export const AdminStudentCertificates: React.FC<AdminStudentCertificatesProps> = ({ students }) => {
  const { user } = useAuth();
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

  const eligible = useMemo(() => students.filter((student) =>
    type === 'Bonafide'
      ? student.academic_status === 'Active'
      : type === 'Character'
        ? student.academic_status !== 'Suspended'
        : student.academic_status === 'Inactive' || student.academic_status === 'Graduated'
  ), [students, type]);
  const visible = useMemo(() => eligible.filter((student) =>
    [student.full_name, student.father_name, student.admission_no, student.roll_no, student.class_name]
      .join(' ').toLowerCase().includes(query.toLowerCase())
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
    ? new Intl.DateTimeFormat('en-PK', {
        timeZone: 'Asia/Karachi', day: 'numeric', month: 'long', year: 'numeric',
      }).format(new Date(issueDate + 'T12:00:00+05:00'))
    : '________________';
  const leavingDateText = leavingDate
    ? new Intl.DateTimeFormat('en-PK', {
        timeZone: 'Asia/Karachi', day: 'numeric', month: 'long', year: 'numeric',
      }).format(new Date(leavingDate + 'T12:00:00+05:00'))
    : '________________';

  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900">
            <Award className="h-6 w-6 text-indigo-700" />Student Certificate Generator
          </h2>
          <p className="mt-1 text-sm text-neutral-500">Prepare print-ready bonafide, character and school leaving certificates.</p>
        </div>
        <button type="button" onClick={printCertificate} disabled={!student || !issueDate}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40">
          <Printer className="h-4 w-4" />Print certificate
        </button>
      </header>

      <div className="no-print grid gap-4 rounded-2xl border bg-white p-4 md:grid-cols-2">
        <div className="space-y-3">
          <label className="block space-y-1 text-xs font-semibold">Certificate type
            <select value={type} onChange={(event) => setType(event.target.value as CertificateType)}
              className="w-full rounded-xl border px-3 py-2.5 text-sm">
              <option value="Bonafide">Bonafide Certificate</option>
              <option value="Character">Character Certificate</option>
              <option value="Leaving">School Leaving Certificate</option>
            </select>
          </label>
          <label className="block space-y-1 text-xs font-semibold">Find student
            <div className="relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-neutral-400" />
              <input value={query} onChange={(event) => setQuery(event.target.value)}
                placeholder="Name, admission or roll number"
                className="w-full rounded-xl border py-2.5 pl-9 pr-3 text-sm" />
            </div>
          </label>
          <label className="block space-y-1 text-xs font-semibold">Student
            <select required value={studentId} onChange={(event) => {
              setStudentId(event.target.value);
              const selected = eligible.find((item) => item.id === event.target.value);
              if (selected) setLastClass(selected.class_name);
            }} className="w-full rounded-xl border px-3 py-2.5 text-sm">
              <option value="">Select a student</option>
              {visible.map((item) => <option key={item.id} value={item.id}>
                {item.full_name} · {item.admission_no} · {item.class_name}
              </option>)}
            </select>
          </label>
          <label className="block space-y-1 text-xs font-semibold">Issue date
            <input type="date" required max={schoolToday()} value={issueDate}
              onChange={(event) => setIssueDate(event.target.value)}
              className="w-full rounded-xl border px-3 py-2.5 text-sm" />
          </label>
          <label className="block space-y-1 text-xs font-semibold">Reference number (optional)
            <input maxLength={80} value={reference} onChange={(event) => setReference(event.target.value)}
              className="w-full rounded-xl border px-3 py-2.5 text-sm" placeholder="Approved reference number" />
          </label>
        </div>

        <div className="space-y-3">
          {type === 'Bonafide' && <label className="block space-y-1 text-xs font-semibold">Purpose (optional)
            <textarea maxLength={500} rows={3} value={purpose} onChange={(event) => setPurpose(event.target.value)}
              className="w-full rounded-xl border px-3 py-2.5 text-sm" />
          </label>}
          {type === 'Character' && <label className="block space-y-1 text-xs font-semibold">Conduct assessment
            <select value={conduct} onChange={(event) => setConduct(event.target.value)} className="w-full rounded-xl border px-3 py-2.5 text-sm">
              <option>Excellent</option><option>Very Good</option><option>Good</option><option>Satisfactory</option>
            </select>
          </label>}
          {type === 'Leaving' && <>
            <label className="block space-y-1 text-xs font-semibold">Last class attended
              <input maxLength={100} value={lastClass} onChange={(event) => setLastClass(event.target.value)}
                className="w-full rounded-xl border px-3 py-2.5 text-sm" />
            </label>
            <label className="block space-y-1 text-xs font-semibold">Leaving date
              <input type="date" max={issueDate} value={leavingDate} onChange={(event) => setLeavingDate(event.target.value)}
                className="w-full rounded-xl border px-3 py-2.5 text-sm" />
            </label>
            <label className="block space-y-1 text-xs font-semibold">Remarks (optional)
              <textarea maxLength={500} rows={2} value={remarks} onChange={(event) => setRemarks(event.target.value)}
                className="w-full rounded-xl border px-3 py-2.5 text-sm" />
            </label>
          </>}
          <label className="block space-y-1 text-xs font-semibold">Authorized signatory title
            <input maxLength={80} value={signatory} onChange={(event) => setSignatory(event.target.value)}
              className="w-full rounded-xl border px-3 py-2.5 text-sm" />
          </label>
          <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
            Review all details before printing. This tool does not save, sign or officially issue certificates.
          </p>
        </div>
      </div>

      {!student ? (
        <div className="no-print rounded-2xl border border-dashed bg-white p-10 text-center text-sm text-neutral-500">
          <UserRound className="mx-auto mb-2 h-8 w-8 text-neutral-300" />Select a student to preview the certificate.
        </div>
      ) : (
        <article className="certificate-print mx-auto w-full max-w-[210mm] border-2 border-double border-neutral-500 bg-white p-6 text-neutral-900 shadow-sm sm:p-10">
          <div className="text-center">
            <p className="text-xs font-bold uppercase tracking-[.25em] text-neutral-600">Shawan School & College</p>
            <h3 className="mt-1 text-base font-bold">Paharpur, Dera Ismail Khan</h3>
            <div className="mx-auto my-3 h-px w-2/3 bg-neutral-400" />
            <h1 className="text-xl font-extrabold uppercase tracking-wider sm:text-2xl">{labels[type]}</h1>
          </div>
          <div className="mt-5 flex flex-wrap justify-between gap-2 text-xs">
            <span className="break-words">Ref: {reference.trim() || '________________'}</span>
            <span>Date: {dateText}</span>
          </div>
          <div className="mt-6 space-y-3 text-justify text-sm leading-6 certificate-copy">
            {type === 'Bonafide' && <p>
              This is to certify that <strong>{student.full_name}</strong>, son/daughter of <strong>{student.father_name}</strong>,
              admission number <strong>{student.admission_no}</strong>, roll number <strong>{student.roll_no || '—'}</strong>,
              is a student of this institution in class <strong>{student.class_name}{student.section ? ' (' + student.section + ')' : ''}</strong>.
              {purpose.trim() ? ' This certificate is issued upon request for: ' + purpose.trim() + '.' : ' This certificate is issued upon request for official purposes.'}
            </p>}
            {type === 'Character' && <p>
              This is to certify that <strong>{student.full_name}</strong>, son/daughter of <strong>{student.father_name}</strong>,
              bearing admission number <strong>{student.admission_no}</strong>, {student.academic_status === 'Active' ? 'is' : 'was'}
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
          <div className="mt-12 flex justify-between gap-8 text-center text-xs">
            <div className="w-44 border-t border-neutral-700 pt-2">School stamp</div>
            <div className="w-52 border-t border-neutral-700 pt-2">
              <strong className="break-words">{signatory.trim() || 'Authorized Signatory'}</strong><br />Signature
            </div>
          </div>
          <p className="mt-8 text-center text-[9px] text-neutral-500">
            Computer-generated preview · Verify and authorize before official use
          </p>
        </article>
      )}

      <style>{`
        .certificate-copy, .certificate-print { overflow-wrap: anywhere; word-break: normal; }
        .certificate-copy p { break-inside: avoid; }
        @media print {
          @page { size: A4 portrait; margin: 10mm; }
          html, body { margin: 0 !important; padding: 0 !important; }
          body * { visibility: hidden !important; }
          .certificate-print, .certificate-print * { visibility: visible !important; }
          .certificate-print {
            position: absolute; left: 0; top: 0; width: 190mm; max-width: none;
            margin: 0; padding: 8mm !important; border: 2px double #555 !important;
            box-shadow: none !important; font-size: 10pt; line-height: 1.3;
            break-inside: auto; page-break-inside: auto;
          }
          .certificate-print h1 { font-size: 17pt !important; }
          .certificate-print .certificate-copy { font-size: 9.5pt; line-height: 1.35; }
          .certificate-print .certificate-copy p { margin: 0 0 3mm; }
          .certificate-print .mt-12 { margin-top: 10mm !important; }
          .certificate-print .mt-8 { margin-top: 5mm !important; }
          .no-print { display: none !important; }
        }
      `}</style>
    </section>
  );
};
