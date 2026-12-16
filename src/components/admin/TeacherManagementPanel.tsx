import React, { useState } from 'react';
import { AuthenticatedImage } from '../ui/AuthenticatedImage';
import { Pencil, UserX, X, Save, Search, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { Teacher } from '../../types';

interface TeacherManagementPanelProps {
  teachers: Teacher[];
  onTeachersChanged: () => Promise<void>;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

type TeacherForm = {
  name: string;
  email: string;
  qualification: string;
  subject: string;
  classes: string;
  contact_no: string;
  joining_date: string;
  experience: string;
  status: 'Active' | 'On Leave' | 'Resigned' | 'Suspended';
  bio: string;
  profile_photo: string;
};

const toForm = (teacher: Teacher): TeacherForm => ({
  name: teacher.name || '',
  email: teacher.email || '',
  qualification: teacher.qualification || '',
  subject: teacher.subject || '',
  classes: (teacher.classes || []).join(', '),
  contact_no: teacher.contact_no || '',
  joining_date: teacher.joining_date || '',
  experience: teacher.experience || '',
  status: teacher.status === 'Pending' ? 'Active' : teacher.status,
  bio: teacher.bio || '',
  profile_photo: teacher.profile_photo || '',
});

export const TeacherManagementPanel: React.FC<TeacherManagementPanelProps> = ({
  teachers,
  onTeachersChanged,
  onSuccess,
  onError,
}) => {
  const [editingTeacher, setEditingTeacher] = useState<Teacher | null>(null);
  const [form, setForm] = useState<TeacherForm | null>(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);

  const openEditor = (teacher: Teacher) => {
    setEditingTeacher(teacher);
    setForm(toForm(teacher));
  };

  const closeEditor = () => {
    if (saving) return;
    setEditingTeacher(null);
    setForm(null);
  };

  const updateField = <K extends keyof TeacherForm>(key: K, value: TeacherForm[K]) => {
    setForm(previous => previous ? { ...previous, [key]: value } : previous);
  };

  const saveTeacher = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingTeacher || !form) return;
    if (!form.name.trim() || !form.email.trim() || !form.qualification.trim() || !form.subject.trim()) {
      onError('Name, email, qualification and subject are required.');
      return;
    }

    setSaving(true);
    try {
      const updated = await api.updateTeacher(editingTeacher.id, {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        qualification: form.qualification.trim(),
        subject: form.subject.trim(),
        classes: form.classes.split(',').map(value => value.trim()).filter(Boolean),
        contact_no: form.contact_no.trim(),
        joining_date: form.joining_date.trim(),
        experience: form.experience.trim(),
        status: form.status,
        bio: form.bio.trim(),
        profile_photo: form.profile_photo.trim(),
      });
      onSuccess(`Teacher profile for ${updated.name} updated successfully.`);
      setEditingTeacher(null);
      setForm(null);
      await onTeachersChanged();
    } catch (error: unknown) {
      onError(error instanceof Error ? error.message : 'Unable to update teacher profile.');
    } finally {
      setSaving(false);
    }
  };

  const deactivateTeacher = async (teacher: Teacher) => {
    if (teacher.status === 'Resigned') {
      onError('This teacher is already deactivated.');
      return;
    }
    const confirmed = window.confirm(
      `Deactivate ${teacher.name}? Their linked login will be disabled and academic assignment/history records will be retained. This action cannot be undone from this screen.`
    );
    if (!confirmed) return;

    setDeactivatingId(teacher.id);
    try {
      const result = await api.deleteTeacher(teacher.id);
      onSuccess(result.message || `${teacher.name} has been deactivated.`);
      await onTeachersChanged();
    } catch (error: unknown) {
      onError(error instanceof Error ? error.message : 'Unable to deactivate teacher.');
    } finally {
      setDeactivatingId(null);
    }
  };

  const normalizedSearch = search.trim().toLowerCase();
  const visibleTeachers = teachers.filter(teacher =>
    [teacher.name, teacher.email, teacher.subject, teacher.status, teacher.contact_no]
      .some(value => (value || '').toLowerCase().includes(normalizedSearch))
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-neutral-900">Teacher Profile Management</h3>
          <p className="text-xs text-neutral-500">Edit faculty details or safely deactivate a teacher account. Deactivation preserves academic history.</p>
        </div>
        <label className="relative block w-full sm:max-w-xs">
          <Search className="absolute left-3 top-2.5 w-4 h-4 text-neutral-400" />
          <input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search teachers..."
            aria-label="Search teachers"
            className="w-full pl-9 pr-3 py-2 text-xs border border-neutral-300 rounded-lg"
          />
        </label>
      </div>

      {visibleTeachers.length === 0 ? (
        <div className="rounded-xl border border-neutral-200 bg-white p-8 text-center text-xs text-neutral-500">
          {teachers.length === 0 ? 'No teacher profiles are available.' : 'No teachers match this search.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visibleTeachers.map(teacher => (
            <article key={teacher.id} className="rounded-xl border border-neutral-200 bg-white p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h4 className="text-sm font-bold text-neutral-900 truncate">{teacher.name}</h4>
                  <p className="text-xs text-emerald-800">{teacher.subject || 'Subject not set'}</p>
                  <p className="text-[11px] text-neutral-500 break-all">{teacher.email}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-semibold ${teacher.status === 'Active' ? 'bg-emerald-50 text-emerald-800' : teacher.status === 'Resigned' ? 'bg-neutral-100 text-neutral-600' : 'bg-amber-50 text-amber-800'}`}>
                  {teacher.status}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <div className="h-14 w-14 overflow-hidden rounded-full border border-neutral-200 bg-neutral-100 flex items-center justify-center text-sm font-bold text-neutral-500">
                  {teacher.profile_photo ? <AuthenticatedImage src={teacher.profile_photo} alt={`${teacher.name} profile`} className="h-full w-full object-cover" fallback={teacher.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase()} /> : teacher.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase()}
                </div>
                <span className="text-xs text-neutral-500">Profile photo</span>
              </div>
              <div className="text-xs text-neutral-600 space-y-1">
                <p><strong>Qualification:</strong> {teacher.qualification || 'N/A'}</p>
                <p><strong>Phone:</strong> {teacher.contact_no || 'N/A'}</p>
                <p><strong>Classes:</strong> {teacher.classes?.length ? teacher.classes.join(', ') : 'Not assigned'}</p>
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-neutral-100 pt-3">
                <button type="button" onClick={() => openEditor(teacher)} className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50">
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
                <button
                  type="button"
                  onClick={() => void deactivateTeacher(teacher)}
                  disabled={teacher.status === 'Resigned' || deactivatingId === teacher.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {deactivatingId === teacher.id ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <UserX className="w-3.5 h-3.5" />}
                  {teacher.status === 'Resigned' ? 'Deactivated' : 'Deactivate'}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {editingTeacher && form && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="edit-teacher-title">
          <form onSubmit={saveTeacher} className="relative max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
            <button type="button" onClick={closeEditor} disabled={saving} aria-label="Close edit teacher form" className="absolute right-4 top-4 rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 disabled:opacity-50">
              <X className="h-5 w-5" />
            </button>
            <div className="pr-8">
              <h3 id="edit-teacher-title" className="text-base font-bold text-neutral-900">Edit Teacher Profile</h3>
              <p className="text-xs text-neutral-500">Changes to name, email and phone are synchronized with the linked teacher login.</p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Full name *
                <input required maxLength={150} value={form.name} onChange={event => updateField('name', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Email address *
                <input required type="email" maxLength={254} value={form.email} onChange={event => updateField('email', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Qualification *
                <input required maxLength={200} value={form.qualification} onChange={event => updateField('qualification', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Subject *
                <input required maxLength={150} value={form.subject} onChange={event => updateField('subject', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Phone
                <input maxLength={40} value={form.contact_no} onChange={event => updateField('contact_no', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Joining date
                <input value={form.joining_date} onChange={event => updateField('joining_date', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Experience
                <input maxLength={80} value={form.experience} onChange={event => updateField('experience', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700">Employment status
                <select value={form.status} onChange={event => updateField('status', event.target.value as TeacherForm['status'])} className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 font-normal">
                  <option value="Active">Active</option>
                  <option value="On Leave">On Leave</option>
                  <option value="Suspended">Suspended</option>
                  <option value="Resigned">Resigned</option>
                </select>
              </label>
              <label className="space-y-1 text-xs font-semibold text-neutral-700 sm:col-span-2">Assigned classes (comma separated)
                <input value={form.classes} onChange={event => updateField('classes', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
              <div className="space-y-2 sm:col-span-2">
                <label className="block text-xs font-semibold text-neutral-700">Profile photo</label>
                <div className="flex items-center gap-3">
                  <div className="h-20 w-16 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50 flex items-center justify-center text-xs font-bold text-neutral-500">
                    {form.profile_photo ? <AuthenticatedImage src={form.profile_photo} alt="Teacher profile preview" className="h-full w-full object-cover" fallback="PHOTO" /> : 'PHOTO'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <input type="file" accept="image/jpeg,image/png,image/webp" disabled={photoUploading || saving} aria-label="Upload teacher profile photo" className="block w-full text-xs" onChange={async event => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (!file) return;
                      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
                        onError('Choose a JPG, PNG, or WebP image up to 5 MB.');
                        return;
                      }
                      setPhotoUploading(true);
                      try {
                        const dataUrl = await new Promise<string>((resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unable to read image.'));
                          reader.onerror = () => reject(new Error('Unable to read image.'));
                          reader.readAsDataURL(file);
                        });
                        const uploaded = await api.uploadFile(dataUrl, file.name);
                        updateField('profile_photo', uploaded.url);
                      } catch (error: unknown) {
                        onError(error instanceof Error ? error.message : 'Teacher photo upload failed.');
                      } finally {
                        setPhotoUploading(false);
                      }
                    }} />
                    <p className="mt-1 text-[10px] text-neutral-500">JPG, PNG, WebP · maximum 5 MB. Save Changes to apply the photo.</p>
                    {photoUploading && <p className="text-[10px] text-emerald-700">Uploading photo...</p>}
                    {form.profile_photo && <button type="button" disabled={saving || photoUploading} onClick={() => updateField('profile_photo', '')} className="mt-1 text-[10px] font-semibold text-rose-700 disabled:opacity-50">Remove photo</button>}
                  </div>
                </div>
              </div>
              <label className="space-y-1 text-xs font-semibold text-neutral-700 sm:col-span-2">Biography
                <textarea rows={3} maxLength={2000} value={form.bio} onChange={event => updateField('bio', event.target.value)} className="w-full rounded-lg border border-neutral-300 px-3 py-2 font-normal" />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-neutral-100 pt-3">
              <button type="button" onClick={closeEditor} disabled={saving} className="rounded-lg bg-neutral-100 px-4 py-2 text-xs font-semibold text-neutral-700 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">
                <Save className="h-4 w-4" /> {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
