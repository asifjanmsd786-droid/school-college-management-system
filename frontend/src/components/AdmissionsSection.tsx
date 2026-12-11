import React, { useState } from 'react';
import { Send, Search, CheckCircle2, Clock, AlertCircle, FileText, Copy, Check } from 'lucide-react';
import confetti from 'canvas-confetti';
import { api } from '../services/api';
import { ClassItem, AdmissionApplication } from '../types';

interface AdmissionsSectionProps {
  classes: ClassItem[];
  preselectedClass?: string;
}

export const AdmissionsSection: React.FC<AdmissionsSectionProps> = ({
  classes,
  preselectedClass,
}) => {
  const [activeTab, setActiveTab] = useState<'apply' | 'track'>('apply');

  // Form State
  const [studentName, setStudentName] = useState('');
  const [fatherName, setFatherName] = useState('');
  const [dob, setDob] = useState('');
  const [gender, setGender] = useState<'Male' | 'Female' | 'Other'>('Male');
  const [classApplying, setClassApplying] = useState(preselectedClass || classes[0]?.name || 'Grade 9 - Matric');
  const [previousSchool, setPreviousSchool] = useState('');
  const [previousClass, setPreviousClass] = useState('');
  const [previousAcademicSession, setPreviousAcademicSession] = useState('');
  const [previousResult, setPreviousResult] = useState('');
  const [studentContact, setStudentContact] = useState('');
  const [emergencyContact, setEmergencyContact] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [parentEmail, setParentEmail] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianRelation, setGuardianRelation] = useState('Father');
  const [guardianPhone, setGuardianPhone] = useState('');
  const [guardianEmail, setGuardianEmail] = useState('');
  const [guardianAddress, setGuardianAddress] = useState('');
  const [address, setAddress] = useState('');
  const [cityDistrict, setCityDistrict] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedApp, setSubmittedApp] = useState<AdmissionApplication | null>(null);
  const [copied, setCopied] = useState(false);

  // Tracking State
  const [trackRef, setTrackRef] = useState('');
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackedApp, setTrackedApp] = useState<AdmissionApplication | null>(null);
  const [trackError, setTrackError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!studentName || !fatherName || !dob || !parentPhone || !emergencyContact || !guardianName || !guardianRelation || !guardianPhone || !classApplying) {
      setSubmitError('Please fill out all required fields marked with *');
      return;
    }

    setSubmitting(true);
    try {
      const documents = [
        { title: 'Previous School / Academic Record', filename: 'academic_record_pending', verified: false },
      ];

      const res = await api.applyAdmission({
        student_name: studentName,
        father_name: fatherName,
        dob,
        gender,
        class_applying: classApplying,
        previous_school: previousSchool,
        previous_class: previousClass,
        previous_academic_session: previousAcademicSession,
        previous_examination_result: previousResult,
        student_contact: studentContact,
        emergency_contact: emergencyContact,
        parent_phone: parentPhone,
        parent_email: parentEmail,
        guardian_name: guardianName,
        guardian_relation: guardianRelation,
        guardian_phone: guardianPhone,
        guardian_email: guardianEmail,
        guardian_address: guardianAddress,
        address,
        city_district: cityDistrict,
        documents,
      });

      setSubmittedApp(res.application);
      confetti({
        particleCount: 80,
        spread: 60,
        origin: { y: 0.6 },
      });
    } catch (err: any) {
      setSubmitError(err.message || 'Failed to submit application. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTrack = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trackRef.trim()) return;

    setTrackingLoading(true);
    setTrackError(null);
    setTrackedApp(null);

    try {
      const app = await api.trackAdmission(trackRef.trim());
      setTrackedApp(app);
    } catch (err: any) {
      setTrackError('No application found with this reference number. Please verify and re-enter.');
    } finally {
      setTrackingLoading(false);
    }
  };

  const copyRefToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <section id="admissions" className="py-20 bg-white border-b border-neutral-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mb-12">
          <div className="text-xs font-semibold text-emerald-800 tracking-wider uppercase mb-2">
            Admissions & Student Registration
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold text-neutral-950 font-display tracking-tight text-balance mb-4">
            Join Shawan School and College
          </h2>
          <p className="text-sm text-neutral-600 leading-relaxed text-pretty">
            Online admission applications are now open for the 2026–2027 academic session. Submit an application in minutes or
            track the real-time status of your previously submitted reference.
          </p>

          {/* Interactive Navigation Tabs */}
          <div className="mt-6 flex items-center gap-2 p-1 bg-neutral-100 rounded-lg w-fit border border-neutral-200">
            <button
              onClick={() => setActiveTab('apply')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                activeTab === 'apply'
                  ? 'bg-white text-neutral-900 shadow-sm'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              1. Online Admission Form
            </button>
            <button
              onClick={() => setActiveTab('track')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                activeTab === 'track'
                  ? 'bg-white text-neutral-900 shadow-sm'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              2. Track Application Status
            </button>
          </div>
        </div>

        {activeTab === 'apply' ? (
          <div>
            {submittedApp ? (
              <div className="max-w-2xl mx-auto bg-emerald-50 border border-emerald-200 rounded-2xl p-8 sm:p-10 text-center">
                <div className="w-14 h-14 bg-emerald-700 text-white rounded-full flex items-center justify-center mx-auto mb-4 shadow-sm">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <h3 className="text-2xl font-bold text-emerald-950 font-display mb-2">
                  Application Submitted Successfully!
                </h3>
                <p className="text-xs sm:text-sm text-emerald-800 mb-6 max-w-md mx-auto">
                  Your admission application for <strong>{submittedApp.student_name}</strong> into{' '}
                  <strong>{submittedApp.class_applying}</strong> has been received by the academic office.
                </p>

                <div className="bg-white p-5 rounded-xl border border-emerald-200/80 mb-6 inline-block w-full max-w-sm">
                  <span className="text-[11px] font-semibold text-neutral-500 uppercase tracking-wider block mb-1">
                    Your Application Reference Number
                  </span>
                  <div className="flex items-center justify-center gap-2">
                    <span className="text-xl sm:text-2xl font-mono font-bold text-neutral-900 tracking-wider">
                      {submittedApp.application_no}
                    </span>
                    <button
                      onClick={() => copyRefToClipboard(submittedApp.application_no)}
                      className="p-1.5 text-neutral-500 hover:text-neutral-900 rounded border border-neutral-200 hover:bg-neutral-50 cursor-pointer"
                      title="Copy Reference"
                    >
                      {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="text-xs text-neutral-600 space-y-1 mb-8 max-w-md mx-auto">
                  <p>• Save this reference number to track application progress.</p>
                  <p>• School admission committee will contact the parent at: <strong>{submittedApp.parent_phone}</strong></p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    onClick={() => {
                      setTrackRef(submittedApp.application_no);
                      setActiveTab('track');
                    }}
                    className="px-5 py-2.5 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-lg cursor-pointer"
                  >
                    Track Status Now
                  </button>
                  <button
                    onClick={() => {
                      setSubmittedApp(null);
                      setStudentName('');
                      setFatherName('');
                      setParentPhone('');
                      setGuardianName('');
                      setGuardianPhone('');
                      setEmergencyContact('');
                    }}
                    className="px-5 py-2.5 text-xs font-semibold text-neutral-700 bg-white border border-neutral-300 hover:bg-neutral-50 rounded-lg cursor-pointer"
                  >
                    Submit Another Application
                  </button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSubmit}
                className="bg-neutral-50 border border-neutral-200 rounded-2xl p-6 sm:p-10 shadow-sm space-y-8"
              >
                {submitError && (
                  <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                    <span>{submitError}</span>
                  </div>
                )}

                {/* Section 1: Applying & Previous Academic Information */}
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 mb-4 pb-2 border-b border-neutral-200">
                    1. Admission & Previous Academic Information
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1.5">Applying Class *</label>
                      <select value={classApplying} onChange={e => setClassApplying(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700" required>
                        {classes.map(c => <option key={c.id} value={c.name}>{c.name} ({c.grade_level})</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1.5">Previous School / Institute</label>
                      <input type="text" placeholder="School / institute name" value={previousSchool} onChange={e => setPreviousSchool(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1.5">Previous Class</label>
                      <input type="text" placeholder="e.g. Grade 8" value={previousClass} onChange={e => setPreviousClass(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1.5">Previous Academic Session</label>
                      <input type="text" placeholder="e.g. 2025-2026" value={previousAcademicSession} onChange={e => setPreviousAcademicSession(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" />
                    </div>
                    <div className="sm:col-span-2 lg:col-span-4">
                      <label className="block text-xs font-semibold text-neutral-700 mb-1.5">Previous Examination / Result</label>
                      <input type="text" placeholder="e.g. Annual Exam 2025 — 82% / Grade A" value={previousResult} onChange={e => setPreviousResult(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" />
                    </div>
                  </div>
                </div>

                {/* Section 2: Student Information */}
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 mb-4 pb-2 border-b border-neutral-200">2. Student Information</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Full Name *</label><input type="text" placeholder="Student full name" value={studentName} onChange={e => setStudentName(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Father's Name *</label><input type="text" placeholder="Father's complete name" value={fatherName} onChange={e => setFatherName(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Date of Birth *</label><input type="date" value={dob} onChange={e => setDob(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Gender</label><select value={gender} onChange={e => setGender(e.target.value as any)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg"><option value="Male">Male</option><option value="Female">Female</option><option value="Other">Other</option></select></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Student Contact</label><input type="tel" placeholder="Student phone (if applicable)" value={studentContact} onChange={e => setStudentContact(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Emergency Contact *</label><input type="tel" placeholder="Emergency phone" value={emergencyContact} onChange={e => setEmergencyContact(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div className="sm:col-span-2"><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Address</label><input type="text" placeholder="Current / permanent address" value={address} onChange={e => setAddress(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">City / District</label><input type="text" placeholder="e.g. D.I. Khan" value={cityDistrict} onChange={e => setCityDistrict(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" /></div>
                  </div>
                </div>

                {/* Section 3: Guardian / Parent */}
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 mb-4 pb-2 border-b border-neutral-200">3. Guardian / Parent Information</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Guardian Name *</label><input type="text" placeholder="Primary guardian" value={guardianName} onChange={e => setGuardianName(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Relationship *</label><select value={guardianRelation} onChange={e => setGuardianRelation(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg"><option>Father</option><option>Mother</option><option>Guardian</option><option>Brother</option><option>Sister</option><option>Other</option></select></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Guardian Phone *</label><input type="tel" placeholder="Primary guardian phone" value={guardianPhone} onChange={e => setGuardianPhone(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Guardian Email</label><input type="email" placeholder="guardian@example.com" value={guardianEmail} onChange={e => setGuardianEmail(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Parent Phone *</label><input type="tel" placeholder="Parent contact" value={parentPhone} onChange={e => setParentPhone(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" required /></div>
                    <div><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Parent Email</label><input type="email" placeholder="parent@example.com" value={parentEmail} onChange={e => setParentEmail(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" /></div>
                    <div className="sm:col-span-2"><label className="block text-xs font-semibold text-neutral-700 mb-1.5">Guardian Address</label><input type="text" placeholder="Guardian residential address" value={guardianAddress} onChange={e => setGuardianAddress(e.target.value)} className="w-full text-xs py-2.5 px-3 bg-white border border-neutral-300 rounded-lg" /></div>
                  </div>
                </div>

                {/* Section 4: Documents */}
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-900 mb-3 pb-2 border-b border-neutral-200">4. Document Status</h3>
                  <p className="text-xs text-neutral-500">Document verification is completed by the school during review. No B-Form/CNIC field is collected in this online form.</p>
                </div>

                {/* Submission CTA */}
                <div className="pt-4 border-t border-neutral-200 flex items-center justify-between">
                  <span className="text-xs text-neutral-500">
                    No application fee for online pre-registration.
                  </span>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-6 py-3 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg shadow-sm transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Submitting Application...' : 'Submit Application'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        ) : (
          /* Track Application Tab */
          <div className="max-w-2xl mx-auto">
            <form onSubmit={handleTrack} className="flex gap-2 mb-8">
              <div className="relative flex-1">
                <input
                  type="text"
                  placeholder="Enter reference number (e.g. ADM-2026-7841)"
                  value={trackRef}
                  onChange={e => setTrackRef(e.target.value)}
                  className="w-full text-xs sm:text-sm py-3 px-4 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700 font-mono"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={trackingLoading}
                className="px-6 py-3 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer flex items-center gap-1.5 shrink-0"
              >
                <Search className="w-4 h-4" />
                <span>{trackingLoading ? 'Searching...' : 'Track'}</span>
              </button>
            </form>

            {trackError && (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 mb-6 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{trackError}</span>
              </div>
            )}

            {trackedApp && (
              <div className="bg-white border border-neutral-200 rounded-2xl p-6 sm:p-8 shadow-sm space-y-6">
                <div className="flex items-center justify-between pb-4 border-b border-neutral-100">
                  <div>
                    <span className="text-[11px] font-semibold text-neutral-500 uppercase tracking-wider block">
                      Application Tracking Record
                    </span>
                    <span className="text-lg font-mono font-bold text-neutral-900">
                      {trackedApp.application_no}
                    </span>
                  </div>

                  {/* Clean unboxed status with color-blind safe icons */}
                  <div className="text-right">
                    <span className="text-[11px] font-semibold text-neutral-500 uppercase tracking-wider block mb-0.5">
                      Status
                    </span>
                    <span
                      className={`text-xs font-bold inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md ${
                        trackedApp.status === 'Approved'
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : trackedApp.status === 'Under Review' || trackedApp.status === 'Documents Incomplete'
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : trackedApp.status === 'Rejected'
                          ? 'bg-rose-50 text-rose-800 border border-rose-200'
                          : 'bg-neutral-100 text-neutral-800 border border-neutral-200'
                      }`}
                    >
                      {trackedApp.status === 'Approved' && <CheckCircle2 className="w-3.5 h-3.5" />}
                      {trackedApp.status === 'Under Review' || trackedApp.status === 'Documents Incomplete' && <Clock className="w-3.5 h-3.5" />}
                      {trackedApp.status}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs">
                  <div>
                    <span className="text-neutral-500 block">Candidate Name</span>
                    <span className="font-semibold text-neutral-900">{trackedApp.student_name}</span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Father Name</span>
                    <span className="font-semibold text-neutral-900">{trackedApp.father_name}</span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Class Applied</span>
                    <span className="font-semibold text-neutral-900">{trackedApp.class_applying}</span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Submission Date</span>
                    <span className="font-semibold text-neutral-900">
                      {new Date(trackedApp.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Parent Contact</span>
                    <span className="font-semibold text-neutral-900">{trackedApp.parent_phone}</span>
                  </div>
                  <div>
                    <span className="text-neutral-500 block">Previous School</span>
                    <span className="font-semibold text-neutral-900">{trackedApp.previous_school || 'N/A'}</span>
                  </div>
                </div>

                {/* Admin Remarks Note */}
                <div className="bg-neutral-50 p-4 rounded-xl border border-neutral-200 text-xs">
                  <span className="font-bold text-neutral-900 block mb-1">
                    Administrative Remarks & Next Steps:
                  </span>
                  <p className="text-neutral-700">
                    {trackedApp.remarks ||
                      'Your application is under evaluation by the admissions committee. Please bring original B-Form and previous report card to the school office for document verification.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
