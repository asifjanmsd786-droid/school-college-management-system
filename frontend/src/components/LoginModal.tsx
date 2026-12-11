import React, { useState } from 'react';
import {
  X,
  Lock,
  Mail,
  AlertCircle,
  Shield,
  GraduationCap,
  UserCheck,
  Users,
  CheckCircle2,
  Calendar,
  Phone,
  Home,
  User,
  BookOpen,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, setStoredToken } from '../services/api';

interface LoginModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (role: string) => void;
  initialTab?: 'signin' | 'student-signup' | 'parent-signup';
}

export const LoginModal: React.FC<LoginModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  initialTab = 'signin',
}) => {
  const { login, refreshUser } = useAuth();
  const [activeTab, setActiveTab] = useState<'signin' | 'student-signup' | 'parent-signup'>(initialTab);

  // Sign In State
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Student Signup State
  const [stdFullName, setStdFullName] = useState('');
  const [stdEmail, setStdEmail] = useState('');
  const [stdPassword, setStdPassword] = useState('');
  const [stdConfirmPassword, setStdConfirmPassword] = useState('');
  const [stdDob, setStdDob] = useState('2009-05-15');
  const [stdGender, setStdGender] = useState<'Male' | 'Female'>('Male');
  const [stdFatherName, setStdFatherName] = useState('');
  const [stdPhone, setStdPhone] = useState('');
  const [stdAddress, setStdAddress] = useState('Paharpur, Dera Ismail Khan');
  const [stdClassName, setStdClassName] = useState('Grade 9 - Matric');
  const [stdSection, setStdSection] = useState('Section A');

  // Parent Signup State
  const [parFullName, setParFullName] = useState('');
  const [parEmail, setParEmail] = useState('');
  const [parPassword, setParPassword] = useState('');
  const [parConfirmPassword, setParConfirmPassword] = useState('');
  const [parPhone, setParPhone] = useState('');
  const [parAddress, setParAddress] = useState('Paharpur, Dera Ismail Khan');
  const [childAdmNo, setChildAdmNo] = useState('SHAW-2024-001');
  const [childDob, setChildDob] = useState('2009-04-12');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  if (!isOpen) return null;

  // Handle Sign In Submit
  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setError('Please provide email and password');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const user = await login(email, password);
      onSuccess(user.role);
      onClose();
    } catch (err: any) {
      setError(err.message || 'Login failed. Please check credentials.');
    } finally {
      setLoading(false);
    }
  };

  // Handle Student Registration Submit
  const handleStudentSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stdFullName || !stdEmail || !stdPassword || !stdFatherName || !stdClassName) {
      setError('Please fill in all required fields.');
      return;
    }

    if (stdPassword !== stdConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (stdPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await api.registerStudent({
        full_name: stdFullName.trim(),
        email: stdEmail.trim().toLowerCase(),
        password: stdPassword,
        confirm_password: stdConfirmPassword,
        dob: stdDob,
        gender: stdGender,
        father_name: stdFatherName.trim(),
        phone: stdPhone.trim(),
        address: stdAddress.trim(),
        class_name: stdClassName,
        section: stdSection,
      });

      setStoredToken(res.token);
      await refreshUser();
      setSuccessNotice('Student account successfully created! Redirecting to student portal...');
      setTimeout(() => {
        onSuccess('student');
        onClose();
      }, 800);
    } catch (err: any) {
      setError(err.message || 'Student registration failed. Please verify information.');
    } finally {
      setLoading(false);
    }
  };

  // Handle Parent Registration Submit
  const handleParentSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parFullName || !parEmail || !parPassword) {
      setError('Full name, email, and password are required.');
      return;
    }

    if (parPassword !== parConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    if (parPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await api.registerParent({
        full_name: parFullName.trim(),
        email: parEmail.trim().toLowerCase(),
        password: parPassword,
        confirm_password: parConfirmPassword,
        phone: parPhone.trim(),
        address: parAddress.trim(),
        child_admission_no: childAdmNo.trim(),
        child_dob: childDob.trim(),
      });

      setStoredToken(res.token);
      await refreshUser();
      setSuccessNotice('Parent guardian account registered! Redirecting to portal...');
      setTimeout(() => {
        onSuccess('parent');
        onClose();
      }, 800);
    } catch (err: any) {
      setError(err.message || 'Parent registration failed. Please verify credentials.');
    } finally {
      setLoading(false);
    }
  };



  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-xl w-full p-6 sm:p-8 shadow-2xl border border-neutral-200 relative my-8">
        <button
          onClick={onClose}
          className="absolute top-5 right-5 text-neutral-400 hover:text-neutral-700 p-1 rounded-md cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Modal Header */}
        <div className="mb-5">
          <div className="text-xs font-semibold text-emerald-800 tracking-wider uppercase mb-1">
            Official Academic Portal · Paharpur, DI Khan
          </div>
          <h3 className="text-xl sm:text-2xl font-bold text-neutral-900 font-display">
            Shawan School & College
          </h3>
          <p className="text-xs text-neutral-600 mt-0.5">
            Secure school portal authentication
          </p>
        </div>

        {/* Tabs: Sign In / Student Signup / Parent Signup */}
        <div className="flex border-b border-neutral-200 mb-5 gap-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('signin');
              setError(null);
            }}
            className={`pb-2.5 text-xs font-semibold cursor-pointer border-b-2 transition-colors ${
              activeTab === 'signin'
                ? 'border-emerald-800 text-emerald-900'
                : 'border-transparent text-neutral-500 hover:text-neutral-800'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('student-signup');
              setError(null);
            }}
            className={`pb-2.5 text-xs font-semibold cursor-pointer border-b-2 transition-colors ${
              activeTab === 'student-signup'
                ? 'border-emerald-800 text-emerald-900'
                : 'border-transparent text-neutral-500 hover:text-neutral-800'
            }`}
          >
            Student Registration
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('parent-signup');
              setError(null);
            }}
            className={`pb-2.5 text-xs font-semibold cursor-pointer border-b-2 transition-colors ${
              activeTab === 'parent-signup'
                ? 'border-emerald-800 text-emerald-900'
                : 'border-transparent text-neutral-500 hover:text-neutral-800'
            }`}
          >
            Parent Registration
          </button>
        </div>

        {/* Status Alerts */}
        {error && (
          <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 mb-5 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successNotice && (
          <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 mb-5 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successNotice}</span>
          </div>
        )}

        {/* 1. SIGN IN TAB */}
        {activeTab === 'signin' && (
          <div>
            <form onSubmit={handleSignIn} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Email Address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="email"
                    placeholder="name@shawanschool.edu.pk"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    className="w-full text-xs py-2.5 pl-9.5 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    className="w-full text-xs py-2.5 pl-9.5 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg shadow-sm transition-colors cursor-pointer"
              >
                {loading ? 'Authenticating...' : 'Sign In'}
              </button>
            </form>

          </div>
        )}

        {/* 2. STUDENT SIGNUP TAB */}
        {activeTab === 'student-signup' && (
          <form onSubmit={handleStudentSignup} className="space-y-3.5 max-h-[60vh] overflow-y-auto pr-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Student Full Name *
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    placeholder="e.g. Muhammad Bilal"
                    value={stdFullName}
                    onChange={e => setStdFullName(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Father / Guardian Name *
                </label>
                <div className="relative">
                  <Users className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    placeholder="e.g. Tariq Mehmood"
                    value={stdFatherName}
                    onChange={e => setStdFatherName(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-neutral-700 mb-1">
                Student Email Address (for portal login) *
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                <input
                  type="email"
                  placeholder="bilal.student@shawanschool.edu.pk"
                  value={stdEmail}
                  onChange={e => setStdEmail(e.target.value)}
                  className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    placeholder="Min 6 characters"
                    value={stdPassword}
                    onChange={e => setStdPassword(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Confirm Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    placeholder="Re-type password"
                    value={stdConfirmPassword}
                    onChange={e => setStdConfirmPassword(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Date of Birth *
                </label>
                <div className="relative">
                  <Calendar className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="date"
                    value={stdDob}
                    onChange={e => setStdDob(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Gender *
                </label>
                <select
                  value={stdGender}
                  onChange={e => setStdGender(e.target.value as 'Male' | 'Female')}
                  className="w-full text-xs py-2 px-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                >
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Class / Program *
                </label>
                <div className="relative">
                  <BookOpen className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <select
                    value={stdClassName}
                    onChange={e => setStdClassName(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  >
                    <option value="Playgroup & Nursery">Playgroup & Nursery</option>
                    <option value="Kindergarten (KG)">Kindergarten (KG)</option>
                    <option value="Grade 1 - Primary">Grade 1 - Primary</option>
                    <option value="Grade 5 - Primary">Grade 5 - Primary</option>
                    <option value="Grade 8 - Middle">Grade 8 - Middle</option>
                    <option value="Grade 9 - Matric">Grade 9 - Matric (Science)</option>
                    <option value="Grade 10 - Matric">Grade 10 - Matric (Science)</option>
                    <option value="F.Sc Pre-Medical (Part-I)">F.Sc Pre-Medical</option>
                    <option value="F.Sc Pre-Engineering (Part-I)">F.Sc Pre-Engineering</option>
                    <option value="ICS (Computer Science Part-I)">ICS Computer Science</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Section
                </label>
                <input
                  type="text"
                  placeholder="Section A"
                  value={stdSection}
                  onChange={e => setStdSection(e.target.value)}
                  className="w-full text-xs py-2 px-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Phone / WhatsApp
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="tel"
                    placeholder="+92 300 0000000"
                    value={stdPhone}
                    onChange={e => setStdPhone(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Residential Address
                </label>
                <div className="relative">
                  <Home className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    placeholder="Rangpur Road, Paharpur"
                    value={stdAddress}
                    onChange={e => setStdAddress(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg shadow-sm transition-colors cursor-pointer mt-2"
            >
              {loading ? 'Creating Student Profile & Supabase Auth...' : 'Complete Student Registration'}
            </button>
          </form>
        )}

        {/* 3. PARENT SIGNUP TAB */}
        {activeTab === 'parent-signup' && (
          <form onSubmit={handleParentSignup} className="space-y-3.5 max-h-[60vh] overflow-y-auto pr-1">
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 mb-2">
              <strong>Parent Portal Access:</strong> Register here to securely monitor your child's attendance, examination marks, fee receipts, and academic timetable.
            </div>

            <div>
              <label className="block text-xs font-semibold text-neutral-700 mb-1">
                Parent / Guardian Full Name *
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                <input
                  type="text"
                  placeholder="e.g. Haji Ghulam Mustafa"
                  value={parFullName}
                  onChange={e => setParFullName(e.target.value)}
                  className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  required
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-neutral-700 mb-1">
                Parent Email Address *
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                <input
                  type="email"
                  placeholder="parent@example.com"
                  value={parEmail}
                  onChange={e => setParEmail(e.target.value)}
                  className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    placeholder="Min 6 characters"
                    value={parPassword}
                    onChange={e => setParPassword(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Confirm Password *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    placeholder="Re-type password"
                    value={parConfirmPassword}
                    onChange={e => setParConfirmPassword(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                    required
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Phone / WhatsApp Contact
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="tel"
                    placeholder="+92 300 1234567"
                    value={parPhone}
                    onChange={e => setParPhone(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-neutral-700 mb-1">
                  Home Address
                </label>
                <div className="relative">
                  <Home className="w-4 h-4 text-neutral-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    placeholder="Main Bazar, Paharpur"
                    value={parAddress}
                    onChange={e => setParAddress(e.target.value)}
                    className="w-full text-xs py-2 pl-9 pr-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>
              </div>
            </div>

            {/* Child verification fields */}
            <div className="border-t border-neutral-200 pt-3">
              <span className="text-[11px] font-semibold text-neutral-600 uppercase tracking-wider block mb-2">
                Child Custody Verification
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">
                    Child Admission No (e.g. SHAW-2024-001)
                  </label>
                  <input
                    type="text"
                    placeholder="SHAW-2024-001"
                    value={childAdmNo}
                    onChange={e => setChildAdmNo(e.target.value)}
                    className="w-full text-xs py-2 px-3 bg-neutral-50 border border-neutral-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-700 mb-1">
                    Child Date of Birth
                  </label>
                  <input
                    type="date"
                    value={childDob}
                    onChange={e => setChildDob(e.target.value)}
                    className="w-full text-xs py-2 px-3 bg-neutral-50 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg shadow-sm transition-colors cursor-pointer mt-2"
            >
              {loading ? 'Registering Parent Account...' : 'Complete Parent Registration'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
