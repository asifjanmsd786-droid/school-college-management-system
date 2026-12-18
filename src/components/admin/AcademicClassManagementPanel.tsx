import React, { useMemo, useState } from 'react';
import { BookOpen, Plus, Pencil, X, Save, Layers, AlertCircle } from 'lucide-react';
import { api } from '../../services/api';
import { ClassItem, SubjectItem, Teacher } from '../../types';

interface AcademicClassManagementPanelProps {
  classes: ClassItem[];
  subjects: SubjectItem[];
  teachers: Teacher[];
  onClassesChange: React.Dispatch<React.SetStateAction<ClassItem[]>>;
  onSubjectsChange: React.Dispatch<React.SetStateAction<SubjectItem[]>>;
}

type ClassForm = {
  name: string;
  grade_level: string;
  stream: string;
  monthly_tuition_fee: string;
  capacity: string;
  class_teacher: string;
};

type SubjectForm = {
  class_name: string;
  name: string;
  code: string;
  teacher_name: string;
  weekly_periods: string;
};

const emptyClassForm: ClassForm = {
  name: '',
  grade_level: '',
  stream: 'General',
  monthly_tuition_fee: '2500',
  capacity: '40',
  class_teacher: '',
};

const emptySubjectForm: SubjectForm = {
  class_name: '',
  name: '',
  code: '',
  teacher_name: '',
  weekly_periods: '5',
};

export const AcademicClassManagementPanel: React.FC<AcademicClassManagementPanelProps> = ({
  classes,
  subjects,
  teachers,
  onClassesChange,
  onSubjectsChange,
}) => {
  const [classModalOpen, setClassModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassItem | null>(null);
  const [classForm, setClassForm] = useState<ClassForm>(emptyClassForm);
  const [subjectModalOpen, setSubjectModalOpen] = useState(false);
  const [editingSubject, setEditingSubject] = useState<SubjectItem | null>(null);
  const [subjectForm, setSubjectForm] = useState<SubjectForm>(emptySubjectForm);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const selectedClass = classes.find(item => item.id === selectedClassId) || classes[0] || null;
  const selectedSubjects = useMemo(
    () => selectedClass ? subjects.filter(item => item.class_name === selectedClass.name) : [],
    [selectedClass, subjects]
  );

  const openCreateClass = () => {
    setEditingClass(null);
    setClassForm(emptyClassForm);
    setError('');
    setClassModalOpen(true);
  };

  const openEditClass = (item: ClassItem) => {
    setEditingClass(item);
    setClassForm({
      name: item.name,
      grade_level: item.grade_level || '',
      stream: item.stream || 'General',
      monthly_tuition_fee: String(item.monthly_tuition_fee ?? 0),
      capacity: String(item.capacity ?? 40),
      class_teacher: item.class_teacher === 'To be assigned' ? '' : (item.class_teacher || ''),
    });
    setError('');
    setClassModalOpen(true);
  };

  const saveClass = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: classForm.name.trim(),
        grade_level: classForm.grade_level.trim(),
        stream: classForm.stream.trim() || 'General',
        monthly_tuition_fee: Number(classForm.monthly_tuition_fee),
        capacity: Number(classForm.capacity),
        class_teacher: classForm.class_teacher.trim(),
      };
      const saved = editingClass
        ? await api.updateClass(editingClass.id, payload)
        : await api.createClass(payload);
      onClassesChange(current => editingClass
        ? current.map(item => item.id === saved.id ? saved : item)
        : [...current, saved]);
      if (editingClass && editingClass.name !== saved.name) {
        onSubjectsChange(current => current.map(subject =>
          subject.class_name === editingClass.name
            ? { ...subject, class_name: saved.name }
            : subject
        ));
      }
      if (!selectedClassId) setSelectedClassId(saved.id);
      setClassModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Class could not be saved. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const openCreateSubject = () => {
    if (!selectedClass) return;
    setEditingSubject(null);
    setSubjectForm({ ...emptySubjectForm, class_name: selectedClass.name });
    setError('');
    setSubjectModalOpen(true);
  };

  const openEditSubject = (item: SubjectItem) => {
    setEditingSubject(item);
    setSubjectForm({
      class_name: item.class_name,
      name: item.name,
      code: item.code || '',
      teacher_name: item.teacher_name || '',
      weekly_periods: String(item.weekly_periods || 5),
    });
    setError('');
    setSubjectModalOpen(true);
  };

  const saveSubject = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = {
        class_name: subjectForm.class_name,
        name: subjectForm.name.trim(),
        code: subjectForm.code.trim(),
        teacher_name: subjectForm.teacher_name.trim(),
        weekly_periods: Number(subjectForm.weekly_periods),
      };
      const saved = editingSubject
        ? await api.updateSubject(editingSubject.id, payload)
        : await api.createSubject(payload);
      onSubjectsChange(current => editingSubject
        ? current.map(item => item.id === saved.id ? saved : item)
        : [...current, saved]);
      setSelectedClassId(classes.find(item => item.name === saved.class_name)?.id || selectedClassId);
      setSubjectModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Subject could not be saved. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const removeSubject = async (item: SubjectItem) => {
    if (!window.confirm(`Remove ${item.name} from ${item.class_name}? This does not delete student records.`)) return;
    setSaving(true);
    setError('');
    try {
      await api.deleteSubject(item.id);
      onSubjectsChange(current => current.filter(subject => subject.id !== item.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Subject could not be removed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-neutral-900 font-display">Academic Classes &amp; Subjects</h2>
          <p className="text-xs text-neutral-500">Manage class levels, monthly tuition, capacity, class teachers, and subject allocations.</p>
        </div>
        <button type="button" onClick={openCreateClass} className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-lg cursor-pointer">
          <Plus className="w-4 h-4" /> Add Class
        </button>
      </div>

      {error && !classModalOpen && !subjectModalOpen && (
        <div role="alert" className="flex items-start gap-2 p-3 rounded-lg border border-rose-200 bg-rose-50 text-xs text-rose-800">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-neutral-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-neutral-50 text-neutral-600 font-semibold border-b border-neutral-200">
              <tr>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Class</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Level</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Stream</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Monthly Tuition</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Capacity</th>
                <th scope="col" className="py-3 px-4 whitespace-nowrap">Class Teacher</th>
                <th scope="col" className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {classes.length === 0 ? (
                <tr><td colSpan={7} className="py-10 px-4 text-center text-neutral-500">No academic classes configured yet. Select Add Class to create the first class.</td></tr>
              ) : classes.map(item => (
                <tr key={item.id} className="hover:bg-neutral-50/80 transition-colors">
                  <td className="py-3 px-4 font-bold text-neutral-900 whitespace-nowrap">{item.name}</td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    {item.grade_level?.trim() ? item.grade_level : <span className="text-amber-700">Not set</span>}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">{item.stream || 'General'}</td>
                  <td className="py-3 px-4 font-mono tabular-nums font-bold text-emerald-950 whitespace-nowrap">PKR {(Number(item.monthly_tuition_fee) || 0).toLocaleString()}</td>
                  <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">{item.capacity || 40}</td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    {item.class_teacher?.trim() && item.class_teacher !== 'To be assigned' ? item.class_teacher : <span className="text-amber-700">Not assigned</span>}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex justify-end gap-1.5">
                      <button type="button" onClick={() => { setSelectedClassId(item.id); }} className="px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-50 rounded-md cursor-pointer" title="View subjects">Subjects</button>
                      <button type="button" onClick={() => openEditClass(item)} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-neutral-700 hover:bg-neutral-100 rounded-md cursor-pointer" title={`Edit ${item.name}`}>
                        <Pencil className="w-3.5 h-3.5" /> Edit
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <section className="bg-white rounded-2xl border border-neutral-200 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-neutral-900 flex items-center gap-2"><Layers className="w-4 h-4 text-emerald-800" /> Subject Allocations</h3>
            <p className="text-xs text-neutral-500">{selectedClass ? `Subjects assigned to ${selectedClass.name}` : 'Create a class before assigning subjects.'}</p>
          </div>
          <div className="flex items-center gap-2">
            <select aria-label="Select class for subject allocations" value={selectedClass?.id || ''} onChange={event => setSelectedClassId(event.target.value)} className="text-xs py-2 px-3 border border-neutral-300 rounded-lg bg-white" disabled={classes.length === 0}>
              {classes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <button type="button" onClick={openCreateSubject} disabled={!selectedClass} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Add Subject
            </button>
          </div>
        </div>
        {selectedSubjects.length === 0 ? (
          <div className="py-6 text-center text-xs text-neutral-500 border border-dashed border-neutral-200 rounded-xl">
            No subjects assigned to this class yet.
          </div>
        ) : (
          <div className="divide-y divide-neutral-100">
            {selectedSubjects.map(item => (
              <div key={item.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-neutral-900">{item.name} {item.code && <span className="text-[11px] text-neutral-500 font-normal">({item.code})</span>}</div>
                  <div className="text-xs text-neutral-500 mt-1">Teacher: {item.teacher_name || 'Not assigned'} · {item.weekly_periods || 5} periods/week</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button type="button" onClick={() => openEditSubject(item)} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 rounded-md cursor-pointer"><Pencil className="w-3.5 h-3.5" /> Edit</button>
                  <button type="button" onClick={() => removeSubject(item)} disabled={saving} className="px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 rounded-md cursor-pointer">Remove</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {(classModalOpen || subjectModalOpen) && (
        <div className="fixed inset-0 z-[70] bg-neutral-950/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-neutral-200 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-3 border-b border-neutral-100 pb-3 mb-4">
              <div>
                <h3 className="text-base font-bold text-neutral-900">{classModalOpen ? (editingClass ? 'Edit Academic Class' : 'Add Academic Class') : (editingSubject ? 'Edit Subject Allocation' : 'Add Subject Allocation')}</h3>
                <p className="text-xs text-neutral-500 mt-1">Changes are saved to the school database.</p>
              </div>
              <button type="button" onClick={() => { setClassModalOpen(false); setSubjectModalOpen(false); setError(''); }} className="p-1.5 text-neutral-500 hover:bg-neutral-100 rounded-lg cursor-pointer" aria-label="Close dialog"><X className="w-4 h-4" /></button>
            </div>

            {classModalOpen ? (
              <form onSubmit={saveClass} className="space-y-3">
                <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Class Name *</label><input required maxLength={120} value={classForm.name} onChange={event => setClassForm(current => ({ ...current, name: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" placeholder="e.g. Class 9 or F.Sc" /></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Grade / Level</label><input maxLength={80} value={classForm.grade_level} onChange={event => setClassForm(current => ({ ...current, grade_level: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" placeholder="e.g. Intermediate Part I" /></div>
                  <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Stream</label><input maxLength={80} value={classForm.stream} onChange={event => setClassForm(current => ({ ...current, stream: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" placeholder="e.g. Pre-Medical" /></div>
                  <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Monthly Tuition (PKR)</label><input type="number" min="0" max="1000000" step="0.01" value={classForm.monthly_tuition_fee} onChange={event => setClassForm(current => ({ ...current, monthly_tuition_fee: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" /></div>
                  <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Student Capacity</label><input required type="number" min="1" max="1000" step="1" value={classForm.capacity} onChange={event => setClassForm(current => ({ ...current, capacity: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" /></div>
                </div>
                <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Class Teacher</label><select value={classForm.class_teacher} onChange={event => setClassForm(current => ({ ...current, class_teacher: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg"><option value="">Not assigned</option>{classForm.class_teacher && !teachers.some(teacher => teacher.name === classForm.class_teacher) && <option value={classForm.class_teacher}>{classForm.class_teacher} (existing assignment)</option>}{teachers.map(teacher => <option key={teacher.id} value={teacher.name}>{teacher.name}</option>)}</select><p className="text-[11px] text-neutral-500 mt-1">Only active teacher profiles returned by the admin panel are offered.</p></div>
                {error && <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">{error}</div>}
                <div className="flex justify-end gap-2 pt-3 border-t border-neutral-100"><button type="button" onClick={() => setClassModalOpen(false)} disabled={saving} className="px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 rounded-lg">Cancel</button><button type="submit" disabled={saving} className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg"><Save className="w-3.5 h-3.5" />{saving ? 'Saving...' : 'Save Class'}</button></div>
              </form>
            ) : (
              <form onSubmit={saveSubject} className="space-y-3">
                <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Academic Class *</label><select required value={subjectForm.class_name} onChange={event => setSubjectForm(current => ({ ...current, class_name: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg">{classes.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></div>
                <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Subject Name *</label><input required maxLength={120} value={subjectForm.name} onChange={event => setSubjectForm(current => ({ ...current, name: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" placeholder="e.g. Physics" /></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Subject Code</label><input maxLength={40} value={subjectForm.code} onChange={event => setSubjectForm(current => ({ ...current, code: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" /></div>
                  <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Periods per Week</label><input required type="number" min="1" max="50" step="1" value={subjectForm.weekly_periods} onChange={event => setSubjectForm(current => ({ ...current, weekly_periods: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" /></div>
                </div>
                <div><label className="block text-xs font-semibold text-neutral-700 mb-1">Subject Teacher</label><input maxLength={120} list="academic-subject-teachers" value={subjectForm.teacher_name} onChange={event => setSubjectForm(current => ({ ...current, teacher_name: event.target.value }))} className="w-full text-sm py-2 px-3 border border-neutral-300 rounded-lg" placeholder="Select or enter teacher name" /><datalist id="academic-subject-teachers">{teachers.map(teacher => <option key={teacher.id} value={teacher.name} />)}</datalist></div>
                {error && <div role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2">{error}</div>}
                <div className="flex justify-end gap-2 pt-3 border-t border-neutral-100"><button type="button" onClick={() => setSubjectModalOpen(false)} disabled={saving} className="px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 rounded-lg">Cancel</button><button type="submit" disabled={saving || classes.length === 0} className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg"><Save className="w-3.5 h-3.5" />{saving ? 'Saving...' : 'Save Subject'}</button></div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
