import React, { useState, useEffect, useRef } from 'react';
import { AuthenticatedImage } from './ui/AuthenticatedImage';
import { usePanelHistory } from '../hooks/usePanelHistory';
import { QRCodeSVG } from 'qrcode.react';
import {
  User as UserIcon,
  Calendar,
  Clock,
  Award,
  CreditCard,
  Bell,
  Printer,
  ChevronLeft,
  CheckCircle2,
  AlertCircle,
  FileText,
  UserPlus,
  UserMinus,
  Search,
  Users,
  Check,
  Sparkles,
  Send,
  LogOut,
  ShieldCheck,
  Info,
  MapPin,
  Phone,
  Mail,
  GraduationCap,
  Filter,
  CheckCheck,
  RefreshCw,
  HelpCircle,
  BookOpen,
  X,
  MessageSquareText,
  Copy,
  DollarSign,
  Building2,
  UploadCloud,
  Receipt,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useVisiblePolling } from '../hooks/useVisiblePolling';
import { SchoolLoadingScreen } from './ui/SchoolLoadingScreen';
import { api } from '../services/api';
import { AiResponseRenderer } from './ui/AiResponseRenderer';
import { PaymentReceiptModal } from './ui/PaymentReceiptModal';
import {
  Student,
  AttendanceRecord,
  FeeRecord,
  TimetableEntry,
  ResultRecord,
  Announcement,
  PaymentTransaction,
  PaymentSettings,
  OutstandingFeeSummary,
  HomeworkItem,
  HomeworkSubmission,
} from '../types';

interface StudentPortalProps {
  onBackToWebsite: () => void;
}

function normalizeAcademicClassName(value: unknown): string {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^(?:class|grade)\s*[-:]?\s*/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

function formatInquiryTimestamp(value: unknown, includeTime = false): string {
  if (typeof value !== 'string' && !(value instanceof Date)) return 'Date unavailable';
  if (typeof value === 'string' && !value.trim()) return 'Date unavailable';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return 'Date unavailable';
  return includeTime ? date.toLocaleString() : date.toLocaleDateString();
}

export const StudentPortal: React.FC<StudentPortalProps> = ({ onBackToWebsite }) => {
  const { user, studentProfile, refreshUser, logout } = useAuth();
  const [activeTab, setActiveTab] = useState<
    'overview' | 'children' | 'profile' | 'attendance' | 'timetable' | 'results' | 'fees' | 'notices' | 'notifications' | 'inquiries' | 'homework' | 'ai'
  >('overview');
  const handlePanelBack = usePanelHistory('student-parent', activeTab, setActiveTab, onBackToWebsite);

  // Keep each account inside its own portal modules, even if a stale tab state remains.
  useEffect(() => {
    if (user?.role === 'parent' && ['profile', 'homework', 'timetable'].includes(activeTab)) {
      setActiveTab('overview');
    } else if (user?.role === 'student' && ['children', 'inquiries'].includes(activeTab)) {
      setActiveTab('overview');
    }
  }, [user?.role, activeTab]);

  const [student, setStudent] = useState<Student | null>(studentProfile);
  const [studentPhotoSaving, setStudentPhotoSaving] = useState(false);
  const [studentPhotoMessage, setStudentPhotoMessage] = useState('');
  const [linkedStudents, setLinkedStudents] = useState<Student[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>(user?.linked_id || '');

  // Attendance filters: 'all' | 'month' | 'week' | 'custom'
  const [liveQrValue, setLiveQrValue] = useState('');
  const [liveQrExpiresAt, setLiveQrExpiresAt] = useState<string | null>(null);
  const [liveQrLoading, setLiveQrLoading] = useState(false);
  const [liveQrError, setLiveQrError] = useState('');

  const [attendanceFilter, setAttendanceFilter] = useState<'all' | 'month' | 'week' | 'custom'>('all');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');

  const createLiveAttendanceQr = async () => {
    setLiveQrLoading(true);
    setLiveQrError('');
    try {
      const result = await api.createStudentAttendanceQr();
      setLiveQrValue(result.qr_value);
      setLiveQrExpiresAt(result.expires_at);
    } catch (error) {
      setLiveQrError(error instanceof Error ? error.message : 'Unable to generate your attendance QR.');
      setLiveQrValue('');
      setLiveQrExpiresAt(null);
    } finally {
      setLiveQrLoading(false);
    }
  };

  // Timetable day filter
  const [timetableDayFilter, setTimetableDayFilter] = useState<string>('all');

  // Real MongoDB Notifications state
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [notifLoading, setNotifLoading] = useState<boolean>(false);

  // Parent Inquiries state
  const [parentInquiries, setParentInquiries] = useState<any[]>([]);
  const [inquiriesLoading, setInquiriesLoading] = useState<boolean>(false);
  const [inquiriesError, setInquiriesError] = useState<string | null>(null);
  const [showNewInquiryModal, setShowNewInquiryModal] = useState<boolean>(false);
  const [newInquirySubject, setNewInquirySubject] = useState<string>('Fee Structure & Concession');
  const [newInquiryChildId, setNewInquiryChildId] = useState<string>('');
  const [newInquiryMessage, setNewInquiryMessage] = useState<string>('');
  const [submittingInquiry, setSubmittingInquiry] = useState<boolean>(false);
  const [inquirySubmitSuccess, setInquirySubmitSuccess] = useState<string | null>(null);
  const [copiedInquiryRef, setCopiedInquiryRef] = useState<string | null>(null);

  // Portal AI Assistant state
  const [portalAiMessages, setPortalAiMessages] = useState<
    Array<{
      sender: 'user' | 'assistant';
      text: string;
      disambiguationRequired?: boolean;
      candidates?: any[];
      toolUsed?: string;
    }>
  >([
    {
      sender: 'assistant',
      text:
        user?.role === 'parent'
          ? `### Shawan Parent Portal Assistant\n\nAsk questions about verified academic records for your linked children.\n\n* **Attendance:** *"Show my children attendance"* or *"Which of my children have low attendance?"*\n* **Fees & Dues:** *"Which fees are pending?"*\n* **Exam Results:** *"Show my child's latest results"*\n* **Schedule:** *"Show class timetable"*`
          : `### Shawan Student Academic Assistant\n\nAsk questions regarding your personal academic profile, attendance, fees, and class schedule.\n\n* **Attendance:** *"What is my attendance?"* or *"When was I absent?"*\n* **Examination:** *"What are my latest results?"*\n* **Fees:** *"What is my fee balance?"*\n* **Classes:** *"When is my next class?"* or *"Show my timetable"*\n* **Notices:** *"What announcements are there?"*`,
    },
  ]);
  const [portalAiInput, setPortalAiInput] = useState<string>('');
  const [portalAiLoading, setPortalAiLoading] = useState<boolean>(false);

  // Child Linking Modal States
  const [showLinkModal, setShowLinkModal] = useState(false);
  const [fatherName, setFatherName] = useState(user?.name || '');
  const [studentName, setStudentName] = useState('');
  const [className, setClassName] = useState('');
  const [rollNo, setRollNo] = useState('');
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkSuccess, setLinkSuccess] = useState<string | null>(null);

  type LinkModalStep = 'search' | 'confirm_single' | 'select_multiple';
  const [linkStep, setLinkStep] = useState<LinkModalStep>('search');
  const [foundStudents, setFoundStudents] = useState<
    Array<{
      id: string;
      full_name: string;
      class_name: string;
      section: string;
      roll_no: string;
    }>
  >([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>('');

  // Unlink Child Confirmation Modal States
  const [childToUnlink, setChildToUnlink] = useState<Student | null>(null);
  const [unlinkLoading, setUnlinkLoading] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [unlinkSuccess, setUnlinkSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!showLinkModal && !childToUnlink) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showLinkModal && !linkLoading) {
          setShowLinkModal(false);
          setLinkError(null);
          setLinkStep('search');
        }
        if (childToUnlink && !unlinkLoading) {
          setChildToUnlink(null);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showLinkModal, childToUnlink, linkLoading, unlinkLoading]);

  const [attendanceData, setAttendanceData] = useState<{ summary: any; records: AttendanceRecord[] } | null>(null);
  const portalDataRequestRef = useRef(0);
  const parentChildrenRequestRef = useRef(0);
  const [fees, setFees] = useState<FeeRecord[]>([]);
  const [results, setResults] = useState<ResultRecord[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [acknowledgedNoticeIds, setAcknowledgedNoticeIds] = useState<Set<string>>(new Set());
  const [acknowledgingNoticeId, setAcknowledgingNoticeId] = useState<string | null>(null);
  const [homeworkItems, setHomeworkItems] = useState<HomeworkItem[]>([]);
  const [homeworkLoading, setHomeworkLoading] = useState(false);
  const [homeworkError, setHomeworkError] = useState<string | null>(null);
  const [homeworkAnswers, setHomeworkAnswers] = useState<Record<string, string>>({});
  const [homeworkSubmittingId, setHomeworkSubmittingId] = useState<string | null>(null);
  const [homeworkSubmissionMessages, setHomeworkSubmissionMessages] = useState<Record<string, string>>({});
  const [homeworkSubmissionErrorIds, setHomeworkSubmissionErrorIds] = useState<Record<string, boolean>>({});
  const [homeworkSubmissionResults, setHomeworkSubmissionResults] = useState<Record<string, HomeworkSubmission>>({});
  const homeworkScopeVersionRef = useRef(0);
  useEffect(() => {
    homeworkScopeVersionRef.current += 1;
    setHomeworkAnswers({});
    setHomeworkSubmittingId(null);
    setHomeworkSubmissionMessages({});
    setHomeworkSubmissionErrorIds({});
    setHomeworkSubmissionResults({});
  }, [selectedStudentId, user?.id]);
  const [loading, setLoading] = useState(true);
  const [portalError, setPortalError] = useState<string | null>(null);

  // Print DMC and Fee Challan states
  const [printingResult, setPrintingResult] = useState<ResultRecord | null>(null);
  const [printingFee, setPrintingFee] = useState<FeeRecord | null>(null);

  // Online Fee Payment and Receipt states
  const [feeSummary, setFeeSummary] = useState<OutstandingFeeSummary | null>(null);
  const [paymentSettings, setPaymentSettings] = useState<PaymentSettings | null>(null);
  const [paymentHistory, setPaymentHistory] = useState<PaymentTransaction[]>([]);
  const [reuploadingPaymentId, setReuploadingPaymentId] = useState<string | null>(null);
  const [viewingReceiptPayment, setViewingReceiptPayment] = useState<PaymentTransaction | null>(null);
  const [showPayModal, setShowPayModal] = useState<boolean>(false);
  const [payingFee, setPayingFee] = useState<FeeRecord | null>(null);
  const [payAmount, setPayAmount] = useState<number | string>('');
  const [payMethod] = useState<'Bank Deposit'>('Bank Deposit');
  const [payBankName, setPayBankName] = useState<string>('');
  const [payDepositDate, setPayDepositDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [payDepositSlipRef, setPayDepositSlipRef] = useState<string>('');
  const [paySlipAttachmentUrl, setPaySlipAttachmentUrl] = useState<string>('');
  const [paySlipUploading, setPaySlipUploading] = useState<boolean>(false);
  const [paySlipFilename, setPaySlipFilename] = useState<string>('');
  const [paySlipPreviewUrl, setPaySlipPreviewUrl] = useState<string>('');
  const [paySlipPreviewType, setPaySlipPreviewType] = useState<string>('');
  const [payParentPhone, setPayParentPhone] = useState<string>(user?.phone || '');
  const [payNotes, setPayNotes] = useState<string>('');
  const [payModalSubmitting, setPayModalSubmitting] = useState<boolean>(false);
  const [payVoucherLoading, setPayVoucherLoading] = useState<boolean>(false);
  const [payActionError, setPayActionError] = useState<string | null>(null);
  const [payModalError, setPayModalError] = useState<string | null>(null);
  const [payModalSuccess, setPayModalSuccess] = useState<string | null>(null);

  const loadPaymentData = async (targetStudentId?: string) => {
    try {
      const [summary, settings, history] = await Promise.all([
        api.getFeeSummary(targetStudentId).catch(() => null),
        api.getPublicPaymentSettings().catch(() => null),
        api.getParentPaymentHistory().catch(() => []),
      ]);
      if (summary) setFeeSummary(summary);
      if (settings) setPaymentSettings(settings);
      setPaymentHistory(Array.isArray(history) ? history : []);
    } catch (err) {
      console.warn('Payment data load notice:', err);
    }
  };

  // Load Real MongoDB Notifications
  useEffect(() => {
    let cancelled = false;
    if (!user || !['student', 'parent'].includes(user.role)) {
      setAcknowledgedNoticeIds(new Set());
      return () => { cancelled = true; };
    }
    api.getMyNoticeAcknowledgements()
      .then(rows => {
        if (!cancelled) setAcknowledgedNoticeIds(new Set(rows.map(row => row.announcement_id)));
      })
      .catch(error => {
        if (!cancelled) console.warn('Notice acknowledgement history unavailable:', error);
      });
    return () => { cancelled = true; };
  }, [user?.id, user?.role]);

  const loadNotifications = async (showSpinner = true) => {
    try {
      if (showSpinner) setNotifLoading(true);
      const [notifs, unread] = await Promise.allSettled([
        api.getNotifications(),
        api.getUnreadNotificationCount(),
      ]);
      if (notifs.status === 'fulfilled') {
        setNotifications(Array.isArray(notifs.value) ? notifs.value : []);
      }
      if (unread.status === 'fulfilled' && typeof unread.value?.unreadCount === 'number') {
        setUnreadCount(unread.value.unreadCount);
      }
    } catch (err) {
      console.warn('Could not load notifications:', err);
    } finally {
      if (showSpinner) setNotifLoading(false);
    }
  };

  const handleAcknowledgeNotice = async (id: string) => {
    if (!id || acknowledgingNoticeId) return;
    setAcknowledgingNoticeId(id);
    try {
      await api.acknowledgeNotice(id);
      setAcknowledgedNoticeIds(previous => new Set([...previous, id]));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Could not save notice acknowledgement. Please try again.';
      window.alert(message);
    } finally {
      setAcknowledgingNoticeId(null);
    }
  };

  const handleMarkNotificationRead = async (id: string) => {
    try {
      await api.markNotificationRead(id);
      setNotifications(prev => prev.map(n => (n.id === id ? { ...n, read: true } : n)));
      setUnreadCount(prev => Math.max(0, prev - 1));
    } catch (err) {
      console.warn('Failed to mark notification read:', err);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await api.markAllNotificationsRead();
      setNotifications(prev => prev.map(n => ({ ...n, read: true })));
      setUnreadCount(0);
    } catch (err) {
      console.warn('Failed to mark all notifications read:', err);
    }
  };

  const refreshHomework = async (showSpinner = true) => {
    const scopeVersion = homeworkScopeVersionRef.current;
    if (showSpinner) setHomeworkLoading(true);
    setHomeworkError(null);
    try {
      const result = await api.getHomework();
      if (scopeVersion !== homeworkScopeVersionRef.current) return;
      const availableHomework = Array.isArray(result?.homework) ? result.homework : [];
      const selectedClass = normalizeAcademicClassName(student?.class_name);
      const selectedSection = String(student?.section || 'A').trim().toLowerCase();
      setHomeworkItems(availableHomework.filter(item =>
        normalizeAcademicClassName(item.class_name) === selectedClass &&
        String(item.section || 'A').trim().toLowerCase() === selectedSection
      ));
      if (user?.role === 'student') {
        try {
          const history = await api.getMyHomeworkSubmissions();
          if (scopeVersion !== homeworkScopeVersionRef.current) return;
          const submissions = history.submissions || [];
          const mapped = Object.fromEntries(submissions.map(item => [item.homework_id, item]));
          const savedAnswers = Object.fromEntries(submissions.map(item => [item.homework_id, item.answer_text]));
          setHomeworkSubmissionResults(mapped);
          setHomeworkAnswers(prev => ({ ...savedAnswers, ...prev }));
          setHomeworkSubmissionMessages(prev => ({ ...prev, __load: '' }));
        } catch {
          if (scopeVersion === homeworkScopeVersionRef.current) {
            setHomeworkSubmissionMessages(prev => ({ ...prev, __load: 'Previous submission status could not be loaded. Refresh to try again.' }));
          }
        }
      }
    } catch (error: unknown) {
      if (scopeVersion === homeworkScopeVersionRef.current) {
        setHomeworkError(error instanceof Error ? error.message : 'Unable to load homework.');
      }
    } finally {
      if (showSpinner && scopeVersion === homeworkScopeVersionRef.current) setHomeworkLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'homework' || !student?.class_name) return;
    refreshHomework();
  }, [activeTab, student?.class_name, student?.section, selectedStudentId, user?.id]);

  const handleHomeworkSubmit = async (homeworkId: string) => {
    const scopeVersion = homeworkScopeVersionRef.current;
    const answer = (homeworkAnswers[homeworkId] || '').trim();
    if (!answer) {
      setHomeworkSubmissionMessages(prev => ({ ...prev, [homeworkId]: 'Please write your answer before submitting.' }));
      setHomeworkSubmissionErrorIds(prev => ({ ...prev, [homeworkId]: true }));
      return;
    }
    setHomeworkSubmittingId(homeworkId);
    setHomeworkSubmissionMessages(prev => ({ ...prev, [homeworkId]: '' }));
    setHomeworkSubmissionErrorIds(prev => ({ ...prev, [homeworkId]: false }));
    try {
      const result = await api.submitStudentHomework(homeworkId, answer);
      if (scopeVersion === homeworkScopeVersionRef.current) {
        setHomeworkSubmissionResults(prev => ({ ...prev, [homeworkId]: result.submission }));
        setHomeworkSubmissionMessages(prev => ({ ...prev, [homeworkId]: result.message }));
        setHomeworkSubmissionErrorIds(prev => ({ ...prev, [homeworkId]: false }));
      }
    } catch (error: unknown) {
      if (scopeVersion === homeworkScopeVersionRef.current) {
        setHomeworkSubmissionMessages(prev => ({ ...prev, [homeworkId]: error instanceof Error ? error.message : 'Submission failed. Please try again.' }));
        setHomeworkSubmissionErrorIds(prev => ({ ...prev, [homeworkId]: true }));
      }
    } finally {
      if (scopeVersion === homeworkScopeVersionRef.current) setHomeworkSubmittingId(null);
    }
  };

  const loadPortalData = async (targetStudentId: string) => {
    const requestId = ++portalDataRequestRef.current;
    if (!targetStudentId) {
      setStudent(null);
      setFees([]);
      setResults([]);
      setTimetable([]);
      setAttendanceData(null);
      setAnnouncements([]);
      setFeeSummary(null);
      setPaymentHistory([]);
      setLoading(false);
      return;
    }

    // Clear the previous student's private data immediately while the next
    // student's records are loading. Ignore responses from superseded requests.
    setLoading(true);
    setPortalError(null);
    setStudent(null);
    setFees([]);
    setResults([]);
    setTimetable([]);
    setAttendanceData(null);
    setAnnouncements([]);
    setFeeSummary(null);
    setPaymentHistory([]);
    try {
      const details = await api.getStudentById(targetStudentId);
      if (requestId !== portalDataRequestRef.current) return;
      setStudent(details.student);
      setFees(details.fees || []);
      setResults(details.results || []);
      setTimetable(details.timetable || []);

      // Attendance summary & records
      try {
        const att = await api.getStudentAttendance(targetStudentId);
        if (requestId !== portalDataRequestRef.current) return;
        setAttendanceData(att);
      } catch (attErr: unknown) {
        if (requestId !== portalDataRequestRef.current) return;
        console.warn('Attendance load notice:', attErr);
        setPortalError(attErr instanceof Error ? attErr.message : 'Unable to load attendance summary.');
      }

      // Notices
      try {
        const anns = await api.getAnnouncements(user?.role === 'parent' ? undefined : { audience: 'Students' });
        if (requestId !== portalDataRequestRef.current) return;
        setAnnouncements(anns);
      } catch (annErr) {
        if (requestId !== portalDataRequestRef.current) return;
        console.warn('Notices load notice:', annErr);
      }

      // Notifications & Fee Payments
      await loadNotifications();
      if (requestId !== portalDataRequestRef.current) return;
      await loadPaymentData(targetStudentId);
    } catch (err: unknown) {
      if (requestId !== portalDataRequestRef.current) return;
      console.warn('Student portal details notice:', err);
      setPortalError(err instanceof Error ? err.message : 'Unable to load student academic records at this time.');
    } finally {
      if (requestId === portalDataRequestRef.current) setLoading(false);
    }
  };

  const loadParentChildren = async () => {
    if (user?.role === 'parent') {
      const requestId = ++parentChildrenRequestRef.current;
      setPortalError(null);
      try {
        const [myKids, classCatalog] = await Promise.all([
          api.getMyStudents(),
          api.getClasses().catch(() => []),
        ]);
        if (requestId !== parentChildrenRequestRef.current) return;
        const canonicalKids = myKids.map(child => {
          const canonicalClass = classCatalog.find(
            item => normalizeAcademicClassName(item.name) === normalizeAcademicClassName(child.class_name)
          );
          return canonicalClass ? { ...child, class_name: canonicalClass.name } : child;
        });
        if (requestId !== parentChildrenRequestRef.current) return;
        setLinkedStudents(canonicalKids);
        if (canonicalKids.length > 0) {
          const target =
            selectedStudentId && canonicalKids.some(k => k.id === selectedStudentId) ? selectedStudentId : canonicalKids[0].id;
          setSelectedStudentId(target);
          await loadPortalData(target);
        } else {
          setStudent(null);
          setFees([]);
          setResults([]);
          setTimetable([]);
          setAttendanceData(null);
          setAnnouncements([]);
          setFeeSummary(null);
          setPaymentHistory([]);
          setLoading(false);
        }
      } catch (e: unknown) {
        if (requestId !== parentChildrenRequestRef.current) return;
        console.warn('Could not load parent children:', e);
        setPortalError(e instanceof Error ? e.message : 'Unable to load linked children records.');
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    if (user.role === 'parent') {
      loadParentChildren();
    } else if (user.role === 'student') {
      const targetId = user.linked_id || studentProfile?.id || '';
      if (targetId) {
        setSelectedStudentId(targetId);
        loadPortalData(targetId);
      } else {
        setLoading(false);
      }
    } else {
      // Administrator or faculty inspecting portal
      const targetId = selectedStudentId || 'std_01';
      setSelectedStudentId(targetId);
      loadPortalData(targetId);
    }
  }, [user]);

  const loadParentInquiries = async (showSpinner = true) => {
    if (!user) return;
    if (showSpinner) setInquiriesLoading(true);
    setInquiriesError(null);
    try {
      const data = await api.getParentInquiries();
      setParentInquiries(data);
    } catch (err: any) {
      setInquiriesError(err.message || 'Failed to fetch inquiries.');
    } finally {
      if (showSpinner) setInquiriesLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'inquiries' && user?.role === 'parent') {
      loadParentInquiries();
    }
  }, [activeTab, user]);

  // Keep notifications and parent replies current without manual page refreshes.
  useVisiblePolling(async () => {
    await loadNotifications(false);
    const latestAnnouncements = await api.getAnnouncements(
      user?.role === 'parent' ? undefined : { audience: 'Students' },
    ).catch(() => null);
    if (Array.isArray(latestAnnouncements)) setAnnouncements(latestAnnouncements);
    if (user?.role === 'parent') await loadParentInquiries(false);
    if (activeTab === 'homework' && student?.class_name) await refreshHomework(false);
    if (activeTab === 'fees') await loadPaymentData(selectedStudentId);
  }, 10000, Boolean(user && ['student', 'parent'].includes(user.role)));

  const handleSubmitInquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInquiryMessage.trim()) return;
    setSubmittingInquiry(true);
    setInquiriesError(null);
    try {
      let inquiryMsg = newInquiryMessage.trim();
      const selectedChild = linkedStudents.find(s => s.id === newInquiryChildId || s.admission_no === newInquiryChildId);
      if (selectedChild) {
        inquiryMsg = `[Student: ${selectedChild.full_name} · Roll: ${selectedChild.roll_no} · Class: ${selectedChild.class_name || ''}]\n\n${inquiryMsg}`;
      }

      const res = await api.sendContactMessage({
        name: user?.name || 'Parent Guardian',
        email: user?.email || '',
        phone: user?.phone || '',
        subject: newInquirySubject,
        message: inquiryMsg,
      });

      setInquirySubmitSuccess(res.reference_no || 'Logged');
      setNewInquiryMessage('');
      setShowNewInquiryModal(false);
      await loadParentInquiries();
    } catch (err: any) {
      setInquiriesError(err.message || 'Failed to submit inquiry.');
    } finally {
      setSubmittingInquiry(false);
    }
  };

  const handleCopyInquiryRef = (refNo: string) => {
    navigator.clipboard.writeText(refNo).then(() => {
      setCopiedInquiryRef(refNo);
      setTimeout(() => setCopiedInquiryRef(null), 2500);
    }).catch(() => {});
  };

  const handleSelectChild = (childId: string) => {
    setSelectedStudentId(childId);
    loadPortalData(childId);
  };

  // Find Child for linking
  const handleFindChild = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fatherName.trim() || !studentName.trim() || !className.trim() || !rollNo.trim()) {
      setLinkError(
        'Please fill in all required verification fields: Father/Guardian Name, Child Name, Class, and Roll Number.'
      );
      return;
    }

    setLinkLoading(true);
    setLinkError(null);
    setLinkSuccess(null);

    try {
      const res = await api.findChildToLink({
        father_name: fatherName.trim(),
        student_name: studentName.trim(),
        class_name: className.trim(),
        roll_no: rollNo.trim(),
      });

      if (!res.matches || res.matches.length === 0) {
        setLinkError('Student could not be verified. Please check the information or contact school administration.');
        return;
      }

      setFoundStudents(res.matches);
      if (res.matches.length === 1) {
        setSelectedCandidateId(res.matches[0].id);
        setLinkStep('confirm_single');
      } else {
        setSelectedCandidateId(res.matches[0].id);
        setLinkStep('select_multiple');
      }
    } catch (err: any) {
      setLinkError(
        err.message ||
          'Student could not be verified. Please check the information or contact school administration.'
      );
    } finally {
      setLinkLoading(false);
    }
  };

  // Confirm and Link Child
  const handleConfirmLink = async (targetId?: string) => {
    const studentIdToLink = targetId || selectedCandidateId;
    if (!studentIdToLink) {
      setLinkError('Please select a student to link.');
      return;
    }

    setLinkLoading(true);
    setLinkError(null);

    try {
      const selectedCandidate = foundStudents.find(candidate => candidate.id === studentIdToLink);
      if (!selectedCandidate) {
        setLinkError('Please search for and select a verified student before confirming the link.');
        return;
      }

      const res = await api.confirmLinkChild({
        student_id: studentIdToLink,
        father_name: fatherName.trim(),
        student_name: selectedCandidate.full_name,
        class_name: selectedCandidate.class_name,
        roll_no: selectedCandidate.roll_no,
      });

      setLinkSuccess(`Successfully linked ${res.student.full_name} to your guardian account!`);
      setLinkedStudents(res.linked_students);
      setSelectedStudentId(res.student.id);
      await loadPortalData(res.student.id);
      await refreshUser();

      setTimeout(() => {
        setShowLinkModal(false);
        setLinkStep('search');
        setLinkSuccess(null);
        setStudentName('');
        setClassName('');
        setRollNo('');
        setFoundStudents([]);
        setSelectedCandidateId('');
      }, 1400);
    } catch (err: any) {
      setLinkError(
        err.message ||
          'Student could not be verified. Please check the information or contact school administration.'
      );
    } finally {
      setLinkLoading(false);
    }
  };

  // Unlink Child
  const handleUnlinkChild = async () => {
    if (!childToUnlink) return;

    setUnlinkLoading(true);
    setUnlinkError(null);

    try {
      const res = await api.unlinkChild(childToUnlink.id);
      setUnlinkSuccess(res.message || `Successfully unlinked ${childToUnlink.full_name}.`);
      setLinkedStudents(res.linked_students);
      await refreshUser();

      if (res.linked_students.length > 0) {
        const nextId = res.active_child_id || res.linked_students[0].id;
        setSelectedStudentId(nextId);
        await loadPortalData(nextId);
      } else {
        setSelectedStudentId('');
        setStudent(null);
        setFees([]);
        setResults([]);
        setTimetable([]);
        setAttendanceData(null);
        setAnnouncements([]);
        setFeeSummary(null);
        setPaymentHistory([]);
      }

      setTimeout(() => {
        setChildToUnlink(null);
        setUnlinkSuccess(null);
      }, 1000);
    } catch (err: any) {
      setUnlinkError(err.message || 'Failed to unlink child.');
    } finally {
      setUnlinkLoading(false);
    }
  };

  // Payment Modal Handlers
  const handleOpenPayModal = async (targetFee?: FeeRecord) => {
    setPayActionError(null);
    setPayModalError(null);
    setPayModalSuccess(null);

    let selectedFee = targetFee;
    if (!selectedFee) {
      setPayVoucherLoading(true);
      try {
        const targetStudentId = selectedStudentId || student?.id || user?.linked_id || '';
        const latestFees = await api.getFees(
          targetStudentId ? { student_id: targetStudentId } : undefined
        );
        const currentFees = Array.isArray(latestFees) ? latestFees : [];
        setFees(currentFees);

        // The summary can include several vouchers. This form submits one voucher
        // at a time, starting with the earliest due outstanding voucher.
        selectedFee = currentFees
          .filter(fee => Number.isFinite(Number(fee.pending_amount)) && Number(fee.pending_amount) > 0)
          .sort((left, right) =>
            String(left.due_date || '9999-12-31').localeCompare(String(right.due_date || '9999-12-31')) ||
            Number(left.year) - Number(right.year)
          )[0];
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unable to load your outstanding fee vouchers.';
        setPayActionError(message);
        setPayVoucherLoading(false);
        return;
      } finally {
        setPayVoucherLoading(false);
      }

      if (!selectedFee) {
        await loadPaymentData(selectedStudentId || student?.id || undefined);
        setPayActionError('No unpaid fee voucher was found. Please refresh the Fees page or contact the accounts office if your balance still shows outstanding.');
        return;
      }
    }

    if (Number(selectedFee.pending_amount) <= 0) {
      setPayActionError('This fee voucher is already fully paid. Refresh the Fees page and select an unpaid voucher.');
      return;
    }

    setPayingFee(selectedFee);
    setPayAmount(selectedFee.pending_amount);
    setPayBankName(paymentSettings?.bank_accounts?.[0]?.bank_name || '');
    setPayDepositDate(new Date().toISOString().split('T')[0]);
    setPayDepositSlipRef('');
    setPaySlipAttachmentUrl('');
    setPaySlipFilename('');
    setPaySlipPreviewUrl('');
    setPaySlipPreviewType('');
    setPayParentPhone(user?.phone || '');
    setPayNotes('');
    setShowPayModal(true);
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingFee) {
      setPayModalError('Please select a valid fee voucher to pay.');
      return;
    }

    const amt = Number(payAmount);
    if (isNaN(amt) || amt <= 0) {
      setPayModalError('Please enter a valid payment amount greater than zero.');
      return;
    }

    if (amt > payingFee.pending_amount) {
      setPayModalError(`Payment amount cannot exceed voucher remaining balance (PKR ${payingFee.pending_amount.toLocaleString()}).`);
      return;
    }

    if (paySlipUploading) {
      setPayModalError('Please wait for the deposit slip upload to finish.');
      return;
    }

    if (payMethod === 'Bank Deposit' && !paySlipAttachmentUrl.includes('/api/documents/')) {
      setPayModalError('Please upload the bank deposit slip and wait until the secure upload is complete before submitting.');
      return;
    }

    setPayModalSubmitting(true);
    setPayModalError(null);
    setPayModalSuccess(null);

    try {
      const res = await api.initiateFeePayment({
        fee_id: payingFee.id,
        student_id: payingFee.student_id,
        amount: amt,
        method: payMethod,
        bank_name: payMethod === 'Bank Deposit' ? payBankName : undefined,
        deposit_date: payMethod === 'Bank Deposit' ? payDepositDate : undefined,
        deposit_slip_ref: payMethod === 'Bank Deposit' ? payDepositSlipRef : undefined,
        receipt_attachment_url: payMethod === 'Bank Deposit' ? paySlipAttachmentUrl : undefined,
        parent_phone: payParentPhone,
        notes: payNotes,
      });

      setPayModalSuccess(res.message || 'Payment submitted successfully and is awaiting admin verification.');

      // Clear every sensitive/form field only after the server confirms persistence.
      setPayAmount('');
      setPayBankName('');
      setPayDepositDate('');
      setPayDepositSlipRef('');
      setPaySlipAttachmentUrl('');
      setPaySlipFilename('');
      setPaySlipPreviewUrl('');
      setPaySlipPreviewType('');
      setPayParentPhone('');
      setPayNotes('');

      const targetStudentId = payingFee.student_id || selectedStudentId || student?.id;
      if (targetStudentId) {
        const details = await api.getStudentById(targetStudentId).catch(() => null);
        if (details?.fees) setFees(details.fees);
        await loadPaymentData(targetStudentId);
      }

      if (res.payment.status === 'Paid') {
        setTimeout(() => setViewingReceiptPayment(res.payment), 1200);
      }

      window.setTimeout(() => {
        setShowPayModal(false);
        setPayingFee(null);
        setPayModalSuccess(null);
      }, 1800);
    } catch (err: any) {
      setPayModalError(err.message || 'Failed to submit fee payment.');
    } finally {
      setPayModalSubmitting(false);
    }
  };

  // Send query to Portal AI
  const handleSendPortalAi = async (textToSend?: string) => {
    const queryText = (textToSend || portalAiInput).trim();
    if (!queryText || portalAiLoading) return;

    setPortalAiMessages(prev => [...prev, { sender: 'user', text: queryText }]);
    setPortalAiInput('');
    setPortalAiLoading(true);

    try {
      const res = await api.queryPortalAi(queryText);
      setPortalAiMessages(prev => [
        ...prev,
        {
          sender: 'assistant',
          text: res.text,
          disambiguationRequired: res.disambiguationRequired,
          candidates: res.candidates,
          toolUsed: res.toolUsed,
        },
      ]);
    } catch (err: any) {
      setPortalAiMessages(prev => [
        ...prev,
        {
          sender: 'assistant',
          text: err.message || 'An error occurred while querying authorized academic records from the database.',
        },
      ]);
    } finally {
      setPortalAiLoading(false);
    }
  };

  // Filter Attendance Records based on attendanceFilter
  const getFilteredAttendance = () => {
    const allRecords = attendanceData?.records || [];
    if (attendanceFilter === 'all') {
      return allRecords;
    }

    const now = new Date();

    if (attendanceFilter === 'week') {
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(now.getDate() - 7);
      const threshold = sevenDaysAgo.toISOString().split('T')[0];
      return allRecords.filter(r => r.date >= threshold);
    }

    if (attendanceFilter === 'month') {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(now.getDate() - 30);
      const threshold = thirtyDaysAgo.toISOString().split('T')[0];
      return allRecords.filter(r => r.date >= threshold);
    }

    if (attendanceFilter === 'custom') {
      return allRecords.filter(r => {
        if (customStartDate && r.date < customStartDate) return false;
        if (customEndDate && r.date > customEndDate) return false;
        return true;
      });
    }

    return allRecords;
  };

  const filteredAttendance = getFilteredAttendance();
  const filteredPresentCount = filteredAttendance.filter(r => r.status === 'Present').length;
  const filteredAbsentCount = filteredAttendance.filter(r => r.status === 'Absent').length;
  const filteredLateCount = filteredAttendance.filter(r => r.status === 'Late').length;
  const filteredLeaveCount = filteredAttendance.filter(r => r.status === 'Leave').length;
  const filteredPercentage =
    filteredAttendance.length > 0
      ? Math.round((filteredPresentCount / filteredAttendance.length) * 100)
      : null;

  // Filter Timetable by day
  const filteredTimetable =
    timetableDayFilter === 'all'
      ? timetable
      : timetable.filter(t => t.day.toLowerCase() === timetableDayFilter.toLowerCase());

  const handlePrint = () => {
    window.print();
  };

  const handleLogout = () => {
    logout();
    onBackToWebsite();
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-neutral-100 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl border border-neutral-200 shadow-sm p-6 sm:p-8 max-w-md w-full text-center space-y-4">
          <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-neutral-900 font-display">Authentication Required</h2>
            <p className="text-xs text-neutral-600 mt-1">
              Please sign in with an authorized student or guardian account to view academic records.
            </p>
          </div>
          <button
            type="button"
            onClick={onBackToWebsite}
            className="w-full py-2.5 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-xl transition-colors cursor-pointer"
          >
            ← Back to School Website
          </button>
        </div>
      </div>
    );
  }

  if (loading) {
    return <SchoolLoadingScreen title="Loading your academic portal" detail="Preparing attendance, results and school updates" />;
  }

  // Printable DMC / Report Card View
  if (printingResult && student) {
    return (
      <div className="ssc-print-root min-h-screen bg-white p-8 max-w-4xl mx-auto print:p-0">
        <div className="no-print mb-6 flex justify-between items-center pb-4 border-b border-neutral-200">
          <button
            onClick={() => setPrintingResult(null)}
            className="px-4 py-2 text-xs font-semibold text-neutral-700 bg-neutral-100 rounded-lg hover:bg-neutral-200 cursor-pointer"
          >
            ← Back to Portal
          </button>
          <button
            onClick={handlePrint}
            className="px-4 py-2 text-xs font-semibold text-white bg-emerald-900 rounded-lg flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <Printer className="w-4 h-4" />
            <span>Print Official Result Card</span>
          </button>
        </div>

        {/* Official DMC Template */}
        <div className="border-4 border-emerald-950 p-8 rounded-xl relative">
          <div className="text-center pb-6 border-b-2 border-neutral-300">
            <h1 className="text-2xl font-bold font-display tracking-tight text-emerald-950 uppercase">
              Shawan School and College
            </h1>
            <p className="text-xs text-neutral-600">Rangpur Road, Paharpur, Dera Ismail Khan, Pakistan</p>
            <p className="text-[11px] font-semibold text-emerald-900 mt-1">
              Affiliated with BISE Dera Ismail Khan · Detailed Marks Certificate (DMC)
            </p>
            <h2 className="text-base font-bold text-neutral-900 mt-3 uppercase tracking-wider underline">
              {printingResult.exam_title}
            </h2>
          </div>

          <div className="grid grid-cols-2 gap-4 py-6 text-xs border-b border-neutral-200">
            <div>
              <p>
                Student Name: <strong>{student.full_name}</strong>
              </p>
              <p>
                Father’s Name: <strong>{student.father_name}</strong>
              </p>
              <p>
                Admission No: <strong className="font-mono">{student.admission_no}</strong>
              </p>
            </div>
            <div className="text-right">
              <p>
                Class & Section:{' '}
                <strong>
                  {student.class_name} ({student.section})
                </strong>
              </p>
              <p>
                Roll No: <strong className="font-mono">{student.roll_no}</strong>
              </p>
              <p>
                Issue Date: <strong>{new Date().toLocaleDateString()}</strong>
              </p>
            </div>
          </div>

          <table className="w-full text-xs my-6 border-collapse">
            <thead>
              <tr className="bg-neutral-100 border-y border-neutral-300">
                <th className="py-2 px-3 text-left">Subject</th>
                <th className="py-2 px-3 text-center">Total Marks</th>
                <th className="py-2 px-3 text-center">Marks Obtained</th>
                <th className="py-2 px-3 text-center">Grade</th>
                <th className="py-2 px-3 text-left">Remarks</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {printingResult.subjects.map((sub, i) => (
                <tr key={`print-sub-${i}-${sub.subject_name}`}>
                  <td className="py-2.5 px-3 font-semibold">{sub.subject_name}</td>
                  <td className="py-2.5 px-3 text-center font-mono">{sub.total_marks}</td>
                  <td className="py-2.5 px-3 text-center font-mono font-bold text-neutral-900">{sub.obtained_marks}</td>
                  <td className="py-2.5 px-3 text-center font-bold">{sub.grade}</td>
                  <td className="py-2.5 px-3 text-neutral-600">
                    {sub.obtained_marks >= sub.total_marks * 0.8 ? 'Excellent' : 'Satisfactory'}
                  </td>
                </tr>
              ))}
              <tr className="bg-neutral-50 font-bold border-t-2 border-neutral-300">
                <td className="py-3 px-3">Aggregate Total</td>
                <td className="py-3 px-3 text-center font-mono">{printingResult.total_marks}</td>
                <td className="py-3 px-3 text-center font-mono text-emerald-950 text-sm">
                  {printingResult.obtained_marks}
                </td>
                <td className="py-3 px-3 text-center text-sm">{printingResult.overall_grade}</td>
                <td className="py-3 px-3">{printingResult.percentage}% Overall</td>
              </tr>
            </tbody>
          </table>

          <div className="bg-neutral-50 p-4 rounded border border-neutral-200 text-xs mb-10">
            <strong>Head Teacher Evaluation:</strong> {printingResult.remarks}
          </div>

          <div className="grid grid-cols-3 gap-6 pt-12 text-center text-xs">
            <div className="border-t border-neutral-400 pt-2 font-semibold">Class Teacher</div>
            <div className="border-t border-neutral-400 pt-2 font-semibold">Exam Controller</div>
            <div className="border-t border-neutral-400 pt-2 font-semibold">Principal Stamp & Signature</div>
          </div>
        </div>
      </div>
    );
  }

  // Printable Fee Challan Voucher View
  if (printingFee && student) {
    return (
      <div className="ssc-print-root min-h-screen bg-white p-8 max-w-4xl mx-auto print:p-0">
        <div className="no-print mb-6 flex justify-between items-center pb-4 border-b border-neutral-200">
          <button
            onClick={() => setPrintingFee(null)}
            className="px-4 py-2 text-xs font-semibold text-neutral-700 bg-neutral-100 rounded-lg hover:bg-neutral-200 cursor-pointer"
          >
            ← Back to Portal
          </button>
          <button
            onClick={handlePrint}
            className="px-4 py-2 text-xs font-semibold text-white bg-emerald-900 rounded-lg flex items-center gap-1.5 cursor-pointer shadow-xs"
          >
            <Printer className="w-4 h-4" />
            <span>Print Fee Challan / Receipt</span>
          </button>
        </div>

        {/* 2-Copy Bank Challan (Student copy & School Accounts copy) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-xs">
          {['Student Copy', 'School Accounts Copy'].map((copyType, idx) => (
            <div key={`copy-${copyType}-${idx}`} className="border-2 border-neutral-800 p-5 rounded-lg space-y-4">
              <div className="text-center border-b border-neutral-300 pb-3">
                <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 block">
                  {copyType}
                </span>
                <h2 className="text-sm font-bold font-display text-emerald-950 uppercase">
                  Shawan School and College
                </h2>
                <p className="text-[10px] text-neutral-600">Rangpur Road, Paharpur, DI Khan</p>
                <p className="text-[10px] font-mono text-neutral-500 mt-1">Challan / Receipt: #{printingFee.id}</p>
              </div>

              <div className="space-y-1 text-[11px]">
                <p>
                  Student: <strong>{student.full_name}</strong>
                </p>
                <p>
                  Father: <strong>{student.father_name}</strong>
                </p>
                <p>
                  Admission No: <strong className="font-mono">{student.admission_no}</strong>
                </p>
                <p>
                  Class:{' '}
                  <strong>
                    {student.class_name} ({student.section})
                  </strong>
                </p>
                <p>
                  Fee Month:{' '}
                  <strong>
                    {printingFee.fee_month} {printingFee.year}
                  </strong>
                </p>
                <p>
                  Due Date: <strong>{printingFee.due_date}</strong>
                </p>
              </div>

              <div className="border-t border-b border-neutral-200 py-2 space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span>Tuition Fee</span>
                  <span className="font-mono">PKR {printingFee.tuition_fee}</span>
                </div>
                {printingFee.other_charges > 0 && (
                  <div className="flex justify-between">
                    <span>Lab / Other Charges</span>
                    <span className="font-mono">PKR {printingFee.other_charges}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold pt-1 border-t border-neutral-200">
                  <span>Total Amount</span>
                  <span className="font-mono">PKR {printingFee.total_amount}</span>
                </div>
                <div className="flex justify-between text-emerald-900 font-bold">
                  <span>Paid Amount</span>
                  <span className="font-mono">PKR {printingFee.paid_amount}</span>
                </div>
                <div className="flex justify-between text-rose-900 font-bold">
                  <span>Balance Payable</span>
                  <span className="font-mono">PKR {printingFee.pending_amount}</span>
                </div>
              </div>

              <div className="pt-8 flex justify-between text-[10px] text-neutral-500">
                <span className="border-t border-neutral-300 pt-1">Depositor Signature</span>
                <span className="border-t border-neutral-300 pt-1">Cashier / Bank Officer</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Calculate fee balance for overview
  const totalPendingFee = fees.filter(f => f.status !== 'Paid').reduce((sum, f) => sum + f.pending_amount, 0);

  // Parent and student workspaces expose different modules and navigation.
  const portalTabs = user?.role === 'parent'
    ? [
        { id: 'overview', label: 'Parent Dashboard', icon: UserIcon },
        { id: 'children', label: 'My Children', icon: Users },
        { id: 'attendance', label: 'Children Attendance', icon: Calendar },
        { id: 'results', label: 'Children Results', icon: Award },
        { id: 'fees', label: 'Children Fees', icon: CreditCard },
        { id: 'notices', label: 'School Announcements', icon: FileText },
        { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
        { id: 'inquiries', label: 'My Inquiries', icon: MessageSquareText },
        { id: 'ai', label: 'Parent AI Assistant', icon: Sparkles },
      ]
    : [
        { id: 'overview', label: 'Student Dashboard', icon: UserIcon },
        { id: 'profile', label: 'My Profile', icon: GraduationCap },
        { id: 'attendance', label: 'My Attendance', icon: Calendar },
        { id: 'results', label: 'My Results', icon: Award },
        { id: 'fees', label: 'My Fees', icon: CreditCard },
        { id: 'homework', label: 'Homework', icon: BookOpen },
        { id: 'timetable', label: 'My Timetable', icon: Clock },
        { id: 'notices', label: 'Announcements', icon: FileText },
        { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadCount },
        { id: 'ai', label: 'AI Study Assistant', icon: Sparkles },
      ];

  return (
    <div className="ssc-portal-shell ssc-student-shell min-h-screen w-full max-w-full overflow-x-hidden flex flex-col">
      {/* Portal Top Bar */}
      <header className="ssc-portal-topbar text-white border-b py-2.5 px-3 sm:px-8 flex items-center justify-between gap-2 sticky top-0 z-40 shadow-sm">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={handlePanelBack}
            aria-label="Go back to previous portal page"
            title="Back to previous page"
            className="min-h-[38px] min-w-[38px] p-2 rounded-xl bg-emerald-900/60 hover:bg-emerald-900 text-emerald-100 flex items-center justify-center shrink-0 border border-emerald-800/80"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onBackToWebsite}
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl bg-emerald-900/60 hover:bg-emerald-900 flex items-center gap-1.5 text-xs font-semibold text-emerald-100 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer border border-emerald-800/80"
          >
            <ChevronLeft className="w-4 h-4 shrink-0" />
            <span>Website</span>
          </button>
          <span className="text-emerald-700 hidden sm:inline" aria-hidden="true">|</span>
          <span className="text-sm font-bold font-display tracking-tight text-white truncate hidden sm:inline">
            {user?.role === 'parent' ? 'Shawan Parent & Guardian Portal' : 'Shawan Student Academic Portal'}
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 text-xs shrink-0">
          {/* Quick Notifications Button */}
          <button
            type="button"
            onClick={() => setActiveTab('notifications')}
            aria-label={`View notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
            className="relative min-h-[38px] min-w-[38px] p-2 text-emerald-200 hover:text-white rounded-xl hover:bg-emerald-900/70 cursor-pointer transition-colors flex items-center justify-center"
            title="View Notifications"
          >
            <Bell className="w-4 h-4" />
            {unreadCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 bg-rose-500 rounded-full ring-2 ring-emerald-950" />
            )}
          </button>

          <strong className="text-white hidden md:inline truncate max-w-[160px]">{user?.name}</strong>
          <span className="text-[11px] font-mono uppercase font-semibold text-emerald-200">
            {user?.role}
          </span>

          {/* Logout Button */}
          <button
            type="button"
            onClick={handleLogout}
            className="min-h-[38px] flex items-center gap-1.5 py-1.5 px-3 bg-emerald-900/80 hover:bg-rose-900 hover:text-white text-emerald-100 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer border border-emerald-800"
            title="Sign out from portal"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </header>

      {/* Main Body */}
      <main id="main-content" className="max-w-7xl mx-auto w-full px-3 sm:px-6 lg:px-8 py-6 sm:py-8 flex-1">
        <aside className="ssc-role-sidebar" aria-label="Student portal navigation">
          <div className="ssc-role-sidebar-brand"><span className="ssc-brand-mark"><GraduationCap size={19}/></span><div><strong>{user?.role === 'parent' ? 'Parent Portal' : 'Student Portal'}</strong><small>{user?.role === 'parent' ? 'Family & guardian workspace' : 'Personal academic workspace'}</small></div></div>
          <nav className="ssc-role-nav" aria-label={user?.role === 'parent' ? 'Parent portal modules' : 'Student portal modules'}>
            {(user?.role === 'parent'
              ? [
                  {id:'family',label:'Family Overview',items:[
                    {id:'overview',label:'Parent Dashboard',icon:BookOpen},
                    {id:'children',label:'My Children',icon:Users},
                  ]},
                  {id:'records',label:'Children Records',items:[
                    {id:'attendance',label:'Children Attendance',icon:Calendar},
                    {id:'results',label:'Children Results',icon:Award},
                    {id:'fees',label:'Children Fees & Payments',icon:CreditCard},
                  ]},
                  {id:'communication',label:'School Communication',items:[
                    {id:'inquiries',label:'Help & Inquiries',icon:MessageSquareText},
                    {id:'notices',label:'School Announcements',icon:Bell},
                    {id:'notifications',label:'Notifications',icon:CheckCheck},
                  ]},
                  {id:'assistant',label:'Parent Support',items:[
                    {id:'ai',label:'Parent AI Assistant',icon:Sparkles},
                  ]},
                ]
              : [
                  {id:'overview',label:'My Workspace',items:[
                    {id:'overview',label:'Student Dashboard',icon:BookOpen},
                    {id:'profile',label:'My Profile',icon:UserIcon},
                  ]},
                  {id:'academics',label:'Learning & Academics',items:[
                    {id:'attendance',label:'My Attendance',icon:Calendar},
                    {id:'timetable',label:'My Timetable',icon:Clock},
                    {id:'results',label:'My Results',icon:Award},
                    {id:'homework',label:'Homework',icon:BookOpen},
                  ]},
                  {id:'services',label:'School Services',items:[
                    {id:'fees',label:'My Fees & Payments',icon:CreditCard},
                    {id:'notices',label:'Announcements',icon:Bell},
                    {id:'notifications',label:'Notifications',icon:CheckCheck},
                  ]},
                  {id:'assistant',label:'Study Support',items:[
                    {id:'ai',label:'AI Study Assistant',icon:Sparkles},
                  ]},
                ]
            ).map(group => (
              <details key={group.id} className="ssc-role-nav-group" open={group.items.some(item => item.id === activeTab)}>
                <summary className="ssc-role-nav-group-title"><span>{group.label}</span><span aria-hidden="true">⌄</span></summary>
                <div className="ssc-role-nav-group-items">
                  {group.items.map(item => {
                    const Icon = item.icon;
                    return <button type="button" key={item.id} onClick={() => setActiveTab(item.id as typeof activeTab)} aria-current={activeTab === item.id ? 'page' : undefined} className={`ssc-role-nav-item ${activeTab === item.id ? 'active' : ''}`}><Icon size={17}/><span>{item.label}</span>{item.id === 'notifications' && unreadCount > 0 ? <em>{unreadCount}</em> : null}</button>;
                  })}
                </div>
              </details>
            ))}
          </nav>
          <div className="ssc-sidebar-foot"><span className="ssc-online-dot"/> Connected to school portal</div>
        </aside>
        <div className="ssc-role-content min-w-0 space-y-5">
        {portalError && (
          <div
            role="alert"
            className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{portalError}</span>
            </div>
            <button
              type="button"
              onClick={() => (user.role === 'parent' ? loadParentChildren() : loadPortalData(selectedStudentId))}
              className="px-3 py-1.5 bg-white hover:bg-rose-100 text-rose-900 border border-rose-200 rounded-lg font-semibold inline-flex items-center gap-1.5 self-start sm:self-auto cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Parent Guardian Section with My Children Selector */}
        {user?.role === 'parent' && activeTab === 'children' && (
          <div className="bg-white rounded-2xl p-5 sm:p-6 mb-6 shadow-xs border border-neutral-200">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-100">
              <div>
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-emerald-800" />
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                    Parent / Guardian Portal
                  </span>
                </div>
                <h2 className="text-lg font-bold text-neutral-900 font-display mt-0.5">
                  Linked Children ({linkedStudents.length})
                </h2>
                <p className="text-xs text-neutral-500">
                  Select a child to view their authorized academic attendance, results, fees, timetable, and records.
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowLinkModal(true);
                  setLinkStep('search');
                  setLinkError(null);
                  setLinkSuccess(null);
                }}
                className="inline-flex items-center justify-center gap-2 py-2 px-4 bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-bold rounded-xl shadow-xs cursor-pointer transition-colors shrink-0"
              >
                <UserPlus className="w-4 h-4" />
                <span>Link Another Child</span>
              </button>
            </div>

            {/* Children Cards List */}
            {linkedStudents.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 pt-4">
                {linkedStudents.map((child, idx) => {
                  const isActive = selectedStudentId === child.id;
                  return (
                    <div
                      key={`linked-student-${child.id || child.admission_no || 'item'}-${idx}`}
                      onClick={() => handleSelectChild(child.id)}
                      className={`relative p-4 rounded-xl border text-left cursor-pointer transition-all ${
                        isActive
                          ? 'border-emerald-800 bg-emerald-50/50 ring-2 ring-emerald-800/20 shadow-xs'
                          : 'border-neutral-200 hover:border-neutral-300 hover:bg-neutral-50/50 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-xs shrink-0 ${
                              isActive ? 'bg-emerald-900 text-white' : 'bg-neutral-100 text-neutral-700'
                            }`}
                          >
                            {idx + 1}
                          </div>
                          <div>
                            <h4 className="text-sm font-bold text-neutral-900 font-display">{child.full_name}</h4>
                            <p className="text-xs text-neutral-600 font-medium">
                              Class {child.class_name} {child.section ? `(${child.section})` : ''} - Roll No{' '}
                              {child.roll_no}
                            </p>
                          </div>
                        </div>

                        {isActive && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-900 text-white shrink-0">
                            <Check className="w-3 h-3" /> Active
                          </span>
                        )}
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-neutral-100 flex items-center justify-between text-[11px]">
                        <span className="text-neutral-500 font-mono">Adm #{child.admission_no}</span>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            setChildToUnlink(child);
                            setUnlinkError(null);
                            setUnlinkSuccess(null);
                          }}
                          className="inline-flex items-center gap-1 text-rose-600 hover:text-rose-800 hover:underline cursor-pointer font-medium"
                          title="Unlink child from your guardian account"
                        >
                          <UserMinus className="w-3.5 h-3.5" />
                          <span>Unlink</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="py-8 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-700 flex items-center justify-center mx-auto text-lg font-bold">
                  ℹ
                </div>
                <h3 className="text-sm font-bold text-neutral-900">No Student Profile Linked Yet</h3>
                <p className="text-xs text-neutral-500 max-w-md mx-auto">
                  Click the button below to link your child using Father/Guardian Name, Child Name, Class, and Roll Number.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowLinkModal(true);
                    setLinkStep('search');
                    setLinkError(null);
                  }}
                  className="px-4 py-2 bg-emerald-900 text-white rounded-xl text-xs font-bold hover:bg-emerald-800 cursor-pointer shadow-xs inline-flex items-center gap-2"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>Link My Child</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Link Child Modal */}
        {showLinkModal && (
          <div
            className="fixed inset-0 z-50 bg-neutral-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => {
              if (!linkLoading) {
                setShowLinkModal(false);
                setLinkError(null);
                setLinkStep('search');
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Link child academic record"
              onClick={e => e.stopPropagation()}
              className="bg-white rounded-2xl max-w-lg w-full p-5 sm:p-7 shadow-2xl border border-neutral-200 relative max-h-[90vh] overflow-y-auto"
            >
              <button
                type="button"
                aria-label="Close link child dialog"
                onClick={() => {
                  setShowLinkModal(false);
                  setLinkError(null);
                  setLinkStep('search');
                }}
                className="absolute top-4 right-4 text-neutral-400 hover:text-neutral-700 p-1.5 rounded-lg hover:bg-neutral-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>

              {linkStep === 'search' && (
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <UserPlus className="w-5 h-5 text-emerald-800" />
                    <h3 className="text-lg font-bold font-display text-neutral-900">Link My Child</h3>
                  </div>
                  <p className="text-xs text-neutral-500 mb-5">
                    Enter your guardian and child information below to find and link your child's academic record.
                  </p>

                  {linkError && (
                    <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 mb-4 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{linkError}</span>
                    </div>
                  )}

                  {linkSuccess && (
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 mb-4 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>{linkSuccess}</span>
                    </div>
                  )}

                  <form onSubmit={handleFindChild} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">Father/Guardian Name *</label>
                      <input
                        type="text"
                        placeholder="e.g. Asif or Muhammad Tariq Khan"
                        value={fatherName}
                        onChange={e => setFatherName(e.target.value)}
                        className="w-full text-xs py-2 px-3 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                        required
                      />
                      <p className="text-[10px] text-neutral-400 mt-1">
                        Must match the guardian/father name registered in school records.
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">Child/Student Name *</label>
                      <input
                        type="text"
                        placeholder="e.g. Usman Ghani or Ahmad Khan"
                        value={studentName}
                        onChange={e => setStudentName(e.target.value)}
                        className="w-full text-xs py-2 px-3 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                        required
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-neutral-700 mb-1">Class *</label>
                        <input
                          type="text"
                          placeholder="e.g. Grade 9 or Grade 5"
                          value={className}
                          onChange={e => setClassName(e.target.value)}
                          className="w-full text-xs py-2 px-3 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                          required
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-neutral-700 mb-1">Roll Number *</label>
                        <input
                          type="text"
                          placeholder="e.g. 110 or 12"
                          value={rollNo}
                          onChange={e => setRollNo(e.target.value)}
                          className="w-full text-xs py-2 px-3 border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                          required
                        />
                      </div>
                    </div>

                    <div className="pt-2 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowLinkModal(false)}
                        className="px-4 py-2 text-xs font-semibold text-neutral-600 bg-neutral-100 hover:bg-neutral-200 rounded-lg cursor-pointer transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={linkLoading}
                        className="px-5 py-2 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer flex items-center gap-1.5 transition-colors shadow-xs"
                      >
                        {linkLoading ? (
                          <>
                            <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                            <span>Verifying...</span>
                          </>
                        ) : (
                          <>
                            <Search className="w-3.5 h-3.5" />
                            <span>Verify Child</span>
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {linkStep === 'confirm_single' && foundStudents.length === 1 && (
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full mb-3">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Student Verified</span>
                  </div>

                  <h3 className="text-base font-bold font-display text-neutral-900 mb-1">Confirm Student Link</h3>
                  <p className="text-xs text-neutral-500 mb-4">
                    The following student record matches your provided guardian and enrollment details:
                  </p>

                  <div className="bg-neutral-50 rounded-xl p-4 border border-neutral-200 space-y-2 mb-5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-neutral-500">Student Name:</span>
                      <strong className="text-neutral-900">{foundStudents[0].full_name}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-neutral-500">Class & Section:</span>
                      <strong className="text-neutral-900">
                        {foundStudents[0].class_name} ({foundStudents[0].section})
                      </strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-neutral-500">Roll Number:</span>
                      <strong className="text-neutral-900 font-mono">{foundStudents[0].roll_no}</strong>
                    </div>
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setLinkStep('search')}
                      disabled={linkLoading}
                      className="px-4 py-2 text-xs font-semibold text-neutral-600 bg-neutral-100 hover:bg-neutral-200 rounded-lg cursor-pointer transition-colors"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={() => handleConfirmLink(foundStudents[0].id)}
                      disabled={linkLoading}
                      className="px-5 py-2 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer flex items-center gap-1.5 transition-colors shadow-xs"
                    >
                      {linkLoading ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                          <span>Linking...</span>
                        </>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Confirm & Link</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {linkStep === 'select_multiple' && foundStudents.length > 0 && (
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1 rounded-full mb-3">
                    <span>Multiple Records Found ({foundStudents.length})</span>
                  </div>

                  <h3 className="text-base font-bold font-display text-neutral-900 mb-1">Select Your Child</h3>
                  <p className="text-xs text-neutral-500 mb-4">
                    Multiple students matched your search criteria. Please select the correct child to confirm and link:
                  </p>

                  <div className="space-y-2.5 mb-5 max-h-60 overflow-y-auto">
                    {foundStudents.map((child, idx) => {
                      const isSelected = selectedCandidateId === child.id;
                      return (
                        <div
                          key={`candidate-child-${child.id || child.roll_no || 'item'}-${idx}`}
                          onClick={() => setSelectedCandidateId(child.id)}
                          className={`p-3.5 rounded-xl border cursor-pointer transition-all flex items-center justify-between ${
                            isSelected
                              ? 'border-emerald-700 bg-emerald-50/60 ring-2 ring-emerald-700/20'
                              : 'border-neutral-200 hover:border-neutral-300 hover:bg-neutral-50/50'
                          }`}
                        >
                          <div>
                            <div className="text-xs font-bold text-neutral-900">{child.full_name}</div>
                            <div className="text-[11px] text-neutral-600 mt-0.5">
                              Class: {child.class_name} {child.section ? `(${child.section})` : ''} · Roll No:{' '}
                              {child.roll_no}
                            </div>
                          </div>
                          <input
                            type="radio"
                            name="candidateChild"
                            checked={isSelected}
                            onChange={() => setSelectedCandidateId(child.id)}
                            className="w-4 h-4 text-emerald-900 border-neutral-300 focus:ring-emerald-700 cursor-pointer"
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setLinkStep('search')}
                      disabled={linkLoading}
                      className="px-4 py-2 text-xs font-semibold text-neutral-600 bg-neutral-100 hover:bg-neutral-200 rounded-lg cursor-pointer transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleConfirmLink()}
                      disabled={linkLoading || !selectedCandidateId}
                      className="px-5 py-2 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-lg cursor-pointer flex items-center gap-1.5 transition-colors shadow-xs"
                    >
                      {linkLoading ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                          <span>Linking...</span>
                        </>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Confirm & Link Selected Child</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Unlink Child Confirmation Modal */}
        {childToUnlink && (
          <div
            className="fixed inset-0 z-50 bg-neutral-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => {
              if (!unlinkLoading) setChildToUnlink(null);
            }}
          >
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="unlink-child-title"
              onClick={e => e.stopPropagation()}
              className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-neutral-200"
            >
              <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-3">
                <UserMinus className="w-6 h-6" />
              </div>

              <h3 id="unlink-child-title" className="text-base font-bold font-display text-neutral-900 text-center mb-1">
                Unlink Child from Guardian Account
              </h3>

              <p className="text-xs text-neutral-600 text-center mb-4">
                Are you sure you want to unlink <strong className="text-neutral-900">{childToUnlink.full_name}</strong>{' '}
                (Class: {childToUnlink.class_name}, Roll No: {childToUnlink.roll_no}) from your parent account?
              </p>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-[11px] text-amber-800 mb-5">
                <strong>Notice:</strong> This only removes the parent-child relationship from your account. The student's
                institutional record will not be permanently deleted.
              </div>

              {unlinkError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 mb-4 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>{unlinkError}</span>
                </div>
              )}

              {unlinkSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 mb-4 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{unlinkSuccess}</span>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setChildToUnlink(null)}
                  disabled={unlinkLoading}
                  className="px-4 py-2 text-xs font-semibold text-neutral-600 bg-neutral-100 hover:bg-neutral-200 rounded-lg cursor-pointer transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleUnlinkChild}
                  disabled={unlinkLoading}
                  className="px-5 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-lg cursor-pointer flex items-center gap-1.5 transition-colors shadow-xs"
                >
                  {unlinkLoading ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Unlinking...</span>
                    </>
                  ) : (
                    <>
                      <UserMinus className="w-3.5 h-3.5" />
                      <span>Unlink Child</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Student Profile Identity Card */}
        {user?.role === 'student' && student ? (
          <div className="bg-white rounded-2xl border border-neutral-200 p-5 sm:p-7 shadow-xs mb-6 sm:mb-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded-2xl bg-emerald-900 text-white font-bold text-2xl flex items-center justify-center shrink-0 shadow-sm">
                {student.full_name ? student.full_name.charAt(0) : 'S'}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-bold text-neutral-900 font-display">{student.full_name}</h2>
                  <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    {student.academic_status || 'Active'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-500 mt-1">
                  <span>
                    Adm No: <strong className="font-mono text-neutral-800">{student.admission_no}</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Roll No: <strong className="font-mono text-neutral-800">{student.roll_no}</strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Class:{' '}
                    <strong className="text-neutral-800">
                      {student.class_name} ({student.section})
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-xs text-neutral-600 bg-neutral-50 p-4 rounded-xl border border-neutral-200/80 w-full md:w-auto">
              <div>
                <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Father Name</span>
                <span className="font-semibold text-neutral-900">{student.father_name || 'Not available'}</span>
              </div>
              <div>
                <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Attendance</span>
                <span className="font-bold text-emerald-800 font-mono">
                  {attendanceData?.summary ? `${attendanceData?.summary?.percentage ?? 0}%` : 'Not available'}
                </span>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <span className="text-neutral-400 block text-[10px] uppercase font-semibold">Fee Status</span>
                <span className="font-bold text-neutral-900">
                  {totalPendingFee === 0 ? (
                    <span className="text-emerald-700">All Cleared</span>
                  ) : (
                    <span className="text-rose-700">Due: PKR {totalPendingFee.toLocaleString()}</span>
                  )}
                </span>
              </div>
            </div>
          </div>
        ) : user?.role === 'student' ? (
          <div className="bg-white rounded-2xl border border-neutral-200 p-8 text-center text-neutral-500 mb-8">
            <p className="text-sm font-semibold">No active student profile loaded.</p>
            <p className="text-xs mt-1">Please contact school administration to verify your student profile.</p>
          </div>
        ) : null}

        {/* Portal Module Navigation Tabs (Responsive & Sticky Horizontal Bar) */}
        <div className="flex items-center gap-2 overflow-x-auto pb-4 mb-6 sm:mb-8 no-scrollbar scroll-smooth">
          {portalTabs.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-3.5 sm:px-4 py-2 sm:py-2.5 text-xs font-semibold rounded-xl transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-neutral-900 text-white shadow-xs'
                    : 'bg-white text-neutral-700 hover:bg-neutral-50 border border-neutral-200'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-emerald-400' : 'text-neutral-500'}`} />
                <span>{tab.label}</span>
                {typeof tab.badge === 'number' && tab.badge > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-500 text-white">
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* ==================================================== */}
        {/* TAB 1: DASHBOARD (OVERVIEW)                          */}
        {/* ==================================================== */}
        {activeTab === 'overview' && user?.role === 'parent' && (
          <div className="space-y-6">
            <section className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-950 to-emerald-900 p-5 sm:p-7 text-white shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-emerald-200">Parent &amp; Guardian Workspace</p>
              <h2 className="mt-2 text-2xl font-bold font-display">Welcome, {user.name}</h2>
              <p className="mt-1 max-w-2xl text-sm text-emerald-100/90">Manage your family’s school communication and follow the academic progress of children linked to your guardian account.</p>
              <div className="mt-5 flex flex-wrap gap-2">
                <button type="button" onClick={() => setActiveTab('children')} className="rounded-xl bg-white px-4 py-2.5 text-xs font-bold text-emerald-950 hover:bg-emerald-50">Manage My Children</button>
                <button type="button" onClick={() => setActiveTab('inquiries')} className="rounded-xl border border-emerald-300/60 px-4 py-2.5 text-xs font-bold text-white hover:bg-white/10">Contact School</button>
              </div>
            </section>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-2xl border border-neutral-200 bg-white p-5">
                <p className="text-xs font-semibold text-neutral-500">Linked Children</p>
                <p className="mt-2 text-3xl font-bold font-mono text-emerald-950">{linkedStudents.length}</p>
                <p className="mt-1 text-[11px] text-neutral-500">Verified student links</p>
              </div>
              <div className="rounded-2xl border border-neutral-200 bg-white p-5">
                <p className="text-xs font-semibold text-neutral-500">School Notifications</p>
                <p className="mt-2 text-3xl font-bold font-mono text-emerald-950">{unreadCount}</p>
                <p className="mt-1 text-[11px] text-neutral-500">Unread updates for your account</p>
              </div>
              <div className="rounded-2xl border border-neutral-200 bg-white p-5">
                <p className="text-xs font-semibold text-neutral-500">My School Inquiries</p>
                <p className="mt-2 text-3xl font-bold font-mono text-emerald-950">{parentInquiries.length}</p>
                <p className="mt-1 text-[11px] text-neutral-500">Official conversations with school</p>
              </div>
            </div>
            <section className="rounded-2xl border border-neutral-200 bg-white p-5 sm:p-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-neutral-900">Your Linked Children</h3>
                  <p className="mt-1 text-xs text-neutral-500">Choose a child to review their authorized school records.</p>
                </div>
                <button type="button" onClick={() => setActiveTab('children')} className="text-xs font-bold text-emerald-800 hover:underline">View all children</button>
              </div>
              {linkedStudents.length > 0 ? (
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {linkedStudents.map((child, index) => (
                    <button key={child.id || child.admission_no || index} type="button" onClick={() => { handleSelectChild(child.id); setActiveTab('attendance'); }} className={`rounded-xl border p-4 text-left transition-colors ${selectedStudentId === child.id ? 'border-emerald-700 bg-emerald-50' : 'border-neutral-200 hover:border-emerald-300 hover:bg-neutral-50'}`}>
                      <span className="block text-sm font-bold text-neutral-900">{child.full_name}</span>
                      <span className="mt-1 block text-xs text-neutral-600">Class {child.class_name || '—'} {child.section ? `· Section ${child.section}` : ''} · Roll {child.roll_no || '—'}</span>
                      <span className="mt-3 inline-flex text-[11px] font-bold text-emerald-800">View child records →</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="mt-4 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-6 text-center">
                  <p className="text-sm font-semibold text-neutral-800">No child linked yet</p>
                  <p className="mt-1 text-xs text-neutral-500">Link your child using the verified guardian name, student name, class and roll number.</p>
                  <button type="button" onClick={() => setActiveTab('children')} className="mt-3 rounded-xl bg-emerald-900 px-4 py-2 text-xs font-bold text-white">Link a Child</button>
                </div>
              )}
            </section>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button type="button" onClick={() => setActiveTab('notices')} className="rounded-2xl border border-neutral-200 bg-white p-5 text-left hover:border-emerald-300">
                <span className="text-sm font-bold text-neutral-900">School Announcements</span>
                <span className="mt-1 block text-xs text-neutral-500">Read notices and official school updates.</span>
              </button>
              <button type="button" onClick={() => setActiveTab('ai')} className="rounded-2xl border border-neutral-200 bg-white p-5 text-left hover:border-emerald-300">
                <span className="text-sm font-bold text-neutral-900">Parent AI Assistant</span>
                <span className="mt-1 block text-xs text-neutral-500">Ask questions about linked children and school services.</span>
              </button>
            </div>
          </div>
        )}

        {activeTab === 'overview' && user?.role === 'student' && (
          <div className="space-y-6">
            {/* Student profile identity card */}
            {student && (
              <section className="relative overflow-hidden rounded-2xl border border-emerald-900/10 bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-900 p-5 sm:p-7 text-white shadow-sm">
                <div className="pointer-events-none absolute -right-10 -top-12 h-44 w-44 rounded-full border border-white/10" />
                <div className="pointer-events-none absolute -right-2 -bottom-24 h-52 w-52 rounded-full border border-white/10" />
                <div className="relative flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
                  <div className="relative h-24 w-24 sm:h-28 sm:w-28 shrink-0 overflow-hidden rounded-2xl border-2 border-white/30 bg-white/10 shadow-lg flex items-center justify-center">
                    {student.profile_image ? (
                      <AuthenticatedImage src={student.profile_image} alt={student.full_name || user.name} className="absolute inset-0 block h-full w-full object-cover object-center" style={{ objectFit: 'cover', objectPosition: 'center', display: 'block' }} fallback={<span className="text-3xl font-bold">{(student.full_name || user.name || 'S').charAt(0)}</span>} />
                    ) : (
                      <span className="text-3xl font-bold">{(student.full_name || user.name || 'S').charAt(0)}</span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-200">Student Profile</p>
                    <h2 className="mt-1 text-2xl sm:text-3xl font-bold font-display truncate">{student.full_name || user.name}</h2>
                    <p className="mt-1 text-sm text-emerald-100/90">{student.class_name || 'Class not assigned'}{student.section ? ` · Section ${student.section}` : ''}</p>
                    <div className="mt-3 flex flex-wrap gap-2 text-[11px] font-semibold">
                      {student.roll_no && <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1">Roll No: {student.roll_no}</span>}
                      {student.admission_no && <span className="rounded-full border border-white/20 bg-white/10 px-3 py-1">Adm: {student.admission_no}</span>}
                      <span className="rounded-full border border-emerald-300/30 bg-emerald-400/15 px-3 py-1">{student.academic_status || 'Active'}</span>
                    </div>
                  </div>
                  <div className="hidden md:block rounded-xl border border-white/15 bg-white/10 px-4 py-3 text-right">
                    <p className="text-[10px] uppercase tracking-wider text-emerald-200">Academic Portal</p>
                    <p className="mt-1 text-sm font-bold">My Workspace</p>
                  </div>
                </div>
              </section>
            )}
            {/* Quick Metrics Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {/* Metric 1: Attendance */}
              <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-500">Attendance Rate</span>
                  <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-800 flex items-center justify-center">
                    <Calendar className="w-4 h-4" />
                  </div>
                </div>
                <div className="mt-3">
                  <div className="text-2xl font-bold font-mono text-emerald-950">
                    {attendanceData?.summary?.total > 0 ? `${attendanceData?.summary?.percentage ?? 0}%` : 'N/A'}
                  </div>
                  <p className="text-xs text-neutral-500 mt-1">
                    {attendanceData?.summary?.total > 0
                      ? `${attendanceData?.summary?.present || 0} Present / ${attendanceData?.summary?.absent || 0} Absent`
                      : 'No attendance records are available yet.'}
                  </p>
                </div>
              </div>

              {/* Metric 2: Examination Results */}
              <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-500">Latest Examination</span>
                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-800 flex items-center justify-center">
                    <Award className="w-4 h-4" />
                  </div>
                </div>
                <div className="mt-3">
                  <div className="text-2xl font-bold font-mono text-neutral-900">
                    {results.length > 0 ? results[0].overall_grade : 'N/A'}
                  </div>
                  <p className="text-xs text-neutral-500 mt-1 truncate">
                    {results.length > 0
                      ? `${results[0].exam_title} (${results[0].percentage}%)`
                      : 'Not available in the database.'}
                  </p>
                </div>
              </div>

              {/* Metric 3: Fee Balance */}
              <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-500">Fee Balance</span>
                  <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-800 flex items-center justify-center">
                    <CreditCard className="w-4 h-4" />
                  </div>
                </div>
                <div className="mt-3">
                  <div
                    className={`text-2xl font-bold font-mono ${
                      totalPendingFee > 0 ? 'text-rose-700' : 'text-emerald-700'
                    }`}
                  >
                    PKR {totalPendingFee.toLocaleString()}
                  </div>
                  <p className="text-xs text-neutral-500 mt-1">
                    {totalPendingFee > 0 ? 'Outstanding dues pending' : 'All institutional fees cleared'}
                  </p>
                </div>
              </div>

              {/* Metric 4: Classes Today / Timetable */}
              <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-neutral-500">Scheduled Periods</span>
                  <div className="w-8 h-8 rounded-lg bg-purple-50 text-purple-800 flex items-center justify-center">
                    <Clock className="w-4 h-4" />
                  </div>
                </div>
                <div className="mt-3">
                  <div className="text-2xl font-bold font-mono text-neutral-900">{timetable.length} Periods</div>
                  <p className="text-xs text-neutral-500 mt-1">
                    {student ? `Class ${student.class_name} (${student.section})` : 'Weekly schedule'}
                  </p>
                </div>
              </div>
            </div>

            {/* Dashboard 2-Column Section */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8">
              {/* Left Column (8 cols): Latest Results + Today Timetable */}
              <div className="lg:col-span-8 space-y-6">
                {/* Latest Examination Assessment Card */}
                <div className="bg-white rounded-2xl border border-neutral-200 p-6 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-bold text-neutral-900 font-display">
                        Latest Examination Assessment
                      </h3>
                      <p className="text-xs text-neutral-500">Official published evaluation from examination board.</p>
                    </div>
                    {results.length > 0 && (
                      <button
                        onClick={() => setActiveTab('results')}
                        className="text-xs font-semibold text-emerald-800 hover:underline cursor-pointer"
                      >
                        View Complete DMC
                      </button>
                    )}
                  </div>

                  {results.length > 0 ? (
                    <div className="space-y-4">
                      <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <span className="text-xs font-bold text-neutral-900 block">{results[0].exam_title}</span>
                          <span className="text-xs text-neutral-500">
                            Aggregate Score: <strong className="font-mono text-neutral-800">{results[0].obtained_marks}/{results[0].total_marks}</strong> · Grade:{' '}
                            <strong className="text-emerald-800">{results[0].overall_grade}</strong> ({results[0].percentage}%)
                          </span>
                          {results[0].remarks && (
                            <p className="text-[11px] text-neutral-600 mt-1 italic">"{results[0].remarks}"</p>
                          )}
                        </div>
                        <button
                          onClick={() => setPrintingResult(results[0])}
                          className="px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-lg flex items-center gap-1.5 self-start sm:self-auto cursor-pointer shadow-xs"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print DMC</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 text-xs text-neutral-500">
                      Not available in the database.
                    </div>
                  )}
                </div>

                {/* Upcoming Schedule / Timetable Preview */}
                <div className="bg-white rounded-2xl border border-neutral-200 p-6 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-bold text-neutral-900 font-display">Weekly Timetable Schedule</h3>
                      <p className="text-xs text-neutral-500">Class periods, teachers, and allocated classrooms.</p>
                    </div>
                    <button
                      onClick={() => setActiveTab('timetable')}
                      className="text-xs font-semibold text-emerald-800 hover:underline cursor-pointer"
                    >
                      View All Days
                    </button>
                  </div>

                  {timetable.length > 0 ? (
                    <div className="divide-y divide-neutral-100 border border-neutral-200 rounded-xl overflow-hidden">
                      {timetable.slice(0, 4).map((tt, idx) => (
                        <div
                          key={`tt-preview-${tt.id || 'item'}-${idx}`}
                          className="p-3.5 bg-neutral-50/50 hover:bg-neutral-50 flex items-center justify-between text-xs"
                        >
                          <div className="flex items-center gap-3">
                            <span className="font-bold text-neutral-900 w-20">{tt.day}</span>
                            <div>
                              <span className="font-semibold text-emerald-950 block">{tt.subject}</span>
                              <span className="text-[11px] text-neutral-500">
                                Teacher: {tt.teacher_name} · Room: {tt.room}
                              </span>
                            </div>
                          </div>
                          <span className="font-mono text-neutral-600 bg-white px-2 py-1 rounded border border-neutral-200">
                            {tt.start_time} - {tt.end_time}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 text-xs text-neutral-500">
                      Not available in the database.
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column (4 cols): Recent Circulars & Notifications */}
              <div className="lg:col-span-4 space-y-6">
                {/* Official Announcements */}
                <div className="bg-white rounded-2xl border border-neutral-200 p-6 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-bold text-neutral-900 font-display">Recent Announcements</h3>
                    <button
                      onClick={() => setActiveTab('notices')}
                      className="text-xs font-semibold text-emerald-800 hover:underline cursor-pointer"
                    >
                      All Notices
                    </button>
                  </div>

                  {announcements.length > 0 ? (
                    <div className="space-y-3">
                      {announcements.slice(0, 3).map((ann, idx) => (
                        <div key={`ann-preview-${ann.id || 'item'}-${idx}`} className="p-3 rounded-xl bg-neutral-50 border border-neutral-200/80 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-neutral-500">
                            <span className="font-semibold text-emerald-900">{ann.category}</span>
                            <span>{ann.date}</span>
                          </div>
                          <h4 className="text-xs font-bold text-neutral-900 leading-snug">{ann.title}</h4>
                          <p className="text-[11px] text-neutral-600 line-clamp-2">{ann.content}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-neutral-500 italic">Not available in the database.</p>
                  )}
                </div>

                {/* Real MongoDB Notifications Preview */}
                <div className="bg-white rounded-2xl border border-neutral-200 p-6 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-bold text-neutral-900 font-display">System Notifications</h3>
                    <button
                      onClick={() => setActiveTab('notifications')}
                      className="text-xs font-semibold text-emerald-800 hover:underline cursor-pointer"
                    >
                      View All ({notifications.length})
                    </button>
                  </div>

                  {notifications.length > 0 ? (
                    <div className="space-y-2.5">
                      {notifications.slice(0, 3).map((notif, idx) => (
                        <div
                          key={`notif-preview-${notif.id || notif._id || 'item'}-${idx}`}
                          onClick={() => {
                            if (!notif.read) handleMarkNotificationRead(notif.id || notif._id);
                          }}
                          className={`p-3 rounded-xl border text-xs cursor-pointer transition-colors ${
                            notif.read
                              ? 'bg-neutral-50 border-neutral-200 text-neutral-600'
                              : 'bg-emerald-50/60 border-emerald-200 text-neutral-900 font-medium'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[10px] text-neutral-400 mb-1">
                            <span>{notif.category || 'System'}</span>
                            <span>{notif.created_at ? new Date(notif.created_at).toLocaleDateString() : 'Recent'}</span>
                          </div>
                          <div className="font-bold text-neutral-900 text-xs">{notif.title}</div>
                          <div className="text-[11px] text-neutral-600 mt-0.5 line-clamp-2">{notif.message}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-neutral-500 italic">No notifications found in the database.</p>
                  )}
                </div>

                {/* AI Assistant Quick Trigger */}
                <div className="bg-emerald-950 text-white rounded-2xl p-5 shadow-xs border border-emerald-900 space-y-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-emerald-400" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                      Portal Intelligence Assistant
                    </h4>
                  </div>
                  <p className="text-xs text-neutral-200 leading-relaxed">
                    Have questions regarding your fee balance, recent exam marks, attendance records, or class schedule?
                  </p>
                  <button
                    onClick={() => setActiveTab('ai')}
                    className="w-full py-2 bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-xs"
                  >
                    <span>Launch AI Assistant</span>
                    <Sparkles className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 2: MY PROFILE                                    */}
        {/* ==================================================== */}
        {user?.role === 'student' && activeTab === 'profile' && student && (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
                <div>
                  <h3 className="text-base font-bold text-neutral-900 font-display">Student Verification Dossier</h3>
                  <p className="text-xs text-neutral-500">
                    Official personal, academic, and guardian records verified by the school administration.
                  </p>
                </div>
                <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-900 border border-emerald-200">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  <span>Verified Mongoose Database Record</span>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                <div className="relative h-24 w-20 shrink-0 overflow-hidden rounded-lg border border-neutral-200 bg-white flex items-center justify-center">
                  {student.profile_image ? <AuthenticatedImage src={student.profile_image} alt={student.full_name} className="absolute inset-0 block h-full w-full object-cover object-center" style={{ objectFit: 'cover', objectPosition: 'center', display: 'block' }} fallback={<span className="text-xl font-bold text-emerald-900">{student.full_name.trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()}</span>} /> : <span className="text-xl font-bold text-emerald-900">{student.full_name.trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()}</span>}
                </div>
                <div className="flex-1 space-y-1 text-center sm:text-left">
                  <p className="text-sm font-bold text-neutral-900">Student ID Photo</p>
                  <p className="text-xs text-neutral-600">Upload a clear JPG, PNG, or WebP photo (maximum 5 MB). It will appear on your school ID card.</p>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-emerald-900 px-3 py-2 text-xs font-semibold text-white">
                    <UploadCloud className="h-3.5 w-3.5" /> {studentPhotoSaving ? 'Uploading…' : 'Choose Photo'}
                    <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={studentPhotoSaving} onChange={async event => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      if (!file) return;
                      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
                        setStudentPhotoMessage('Choose a JPG, PNG, or WebP image up to 5 MB.');
                        return;
                      }
                      setStudentPhotoSaving(true);
                      setStudentPhotoMessage('');
                      try {
                        const dataUrl = await new Promise<string>((resolve, reject) => {
                          const reader = new FileReader();
                          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unable to read image.'));
                          reader.onerror = () => reject(new Error('Unable to read image.'));
                          reader.readAsDataURL(file);
                        });
                        const uploaded = await api.uploadFile(dataUrl, file.name);
                        const saved = await api.updateOwnStudentProfile({ profile_image: uploaded.url });
                        setStudent(saved.student);
                        setStudentPhotoMessage('Photo saved. It will appear on your ID card.');
                      } catch (error: any) {
                        setStudentPhotoMessage(error?.message || 'Photo upload failed.');
                      } finally {
                        setStudentPhotoSaving(false);
                      }
                    }} />
                  </label>
                  {studentPhotoMessage && <p role="status" className="text-xs text-emerald-900">{studentPhotoMessage}</p>}
                </div>
              </div>

              {/* Comprehensive Details Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 text-xs">
                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Full Name</span>
                  <span className="text-sm font-bold text-neutral-900 block">{student.full_name}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Father / Guardian</span>
                  <span className="text-sm font-bold text-neutral-900 block">{student.father_name}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Admission Number</span>
                  <span className="text-sm font-bold font-mono text-neutral-900 block">{student.admission_no}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Roll Number</span>
                  <span className="text-sm font-bold font-mono text-neutral-900 block">{student.roll_no}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Class & Section</span>
                  <span className="text-sm font-bold text-neutral-900 block">
                    {student.class_name} ({student.section})
                  </span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Academic Status</span>
                  <span className="text-sm font-bold text-emerald-800 block">{student.academic_status}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Date of Birth</span>
                  <span className="font-semibold text-neutral-900 block">{student.dob || 'Not recorded'}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Gender</span>
                  <span className="font-semibold text-neutral-900 block">{student.gender || 'Not recorded'}</span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Enrollment Date</span>
                  <span className="font-semibold text-neutral-900 block">
                    {student.admission_date || 'Not recorded'}
                  </span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Guardian Contact Phone</span>
                  <span className="font-semibold text-neutral-900 font-mono block">
                    {student.contact_no || 'Not recorded'}
                  </span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Emergency Contact</span>
                  <span className="font-semibold text-neutral-900 font-mono block">
                    {student.emergency_contact || 'Not recorded'}
                  </span>
                </div>

                <div className="space-y-1 p-3.5 rounded-xl bg-neutral-50 border border-neutral-200">
                  <span className="text-neutral-400 uppercase font-semibold text-[10px] block">Residential Address</span>
                  <span className="font-semibold text-neutral-900 block">{student.address || 'Not recorded'}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 3: ATTENDANCE                                    */}
        {/* ==================================================== */}
        {activeTab === 'attendance' && (
          <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
              <div>
                <h3 className="text-base font-bold text-neutral-900 font-display">Official Attendance Register</h3>
                <p className="text-xs text-neutral-500">
                  Recorded morning register entries marked by the classroom faculty and headmaster.
                </p>
              </div>
              <div className="text-xs font-semibold px-3 py-1.5 bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-lg">
                Filtered Rate: {filteredPercentage === null ? 'N/A' : `${filteredPercentage}%`} ({filteredPresentCount}/{filteredAttendance.length} days)
              </div>
            </div>

            {user?.role === 'student' && student && (
              <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-4 sm:p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="max-w-xl">
                    <h4 className="text-sm font-bold text-neutral-900">Live attendance QR</h4>
                    <p className="mt-1 text-xs leading-5 text-neutral-600">
                      Generate a one-time QR for your teacher to scan. It expires after 90 seconds and can only be used once.
                    </p>
                    {liveQrExpiresAt && (
                      <p className="mt-2 text-[11px] font-semibold text-emerald-900">
                        Expires: {new Date(liveQrExpiresAt).toLocaleTimeString()}
                      </p>
                    )}
                    {liveQrError && <p role="alert" className="mt-2 text-xs text-rose-700">{liveQrError}</p>}
                    <button
                      type="button"
                      onClick={createLiveAttendanceQr}
                      disabled={liveQrLoading}
                      className="mt-3 inline-flex items-center gap-2 rounded-xl bg-emerald-950 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {liveQrLoading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                      {liveQrLoading ? 'Generating…' : liveQrValue ? 'Refresh one-time QR' : 'Generate attendance QR'}
                    </button>
                  </div>
                  {liveQrValue && (
                    <div className="flex flex-col items-center gap-2 self-start rounded-xl border border-neutral-200 bg-white p-3">
                      <QRCodeSVG value={liveQrValue} size={176} level="M" marginSize={4} title="One-time student attendance QR" />
                      <span className="text-[10px] font-semibold text-neutral-500">Show this QR to your teacher</span>
                      <button type="button" onClick={() => void navigator.clipboard?.writeText(liveQrValue)} className="text-[11px] font-semibold text-emerald-800 underline">Copy code</button>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Attendance Filter Controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-neutral-50 border border-neutral-200">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-neutral-500" />
                <span className="text-xs font-bold text-neutral-700">Filter Range:</span>
                {(['all', 'week', 'month', 'custom'] as const).map(f => (
                  <button
                    key={f}
                    onClick={() => setAttendanceFilter(f)}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                      attendanceFilter === f
                        ? 'bg-emerald-900 text-white shadow-xs'
                        : 'bg-white text-neutral-700 hover:bg-neutral-100 border border-neutral-200'
                    }`}
                  >
                    {f === 'all' ? 'All Time' : f === 'week' ? 'This Week' : f === 'month' ? 'This Month' : 'Custom'}
                  </button>
                ))}
              </div>

              {attendanceFilter === 'custom' && (
                <div className="flex items-center gap-2 text-xs">
                  <input
                    type="date"
                    value={customStartDate}
                    onChange={e => setCustomStartDate(e.target.value)}
                    className="py-1 px-2 border border-neutral-300 rounded-lg text-xs"
                    placeholder="Start Date"
                  />
                  <span className="text-neutral-400">to</span>
                  <input
                    type="date"
                    value={customEndDate}
                    onChange={e => setCustomEndDate(e.target.value)}
                    className="py-1 px-2 border border-neutral-300 rounded-lg text-xs"
                    placeholder="End Date"
                  />
                </div>
              )}
            </div>

            {/* Attendance Metrics Counters */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-center">
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-xs text-emerald-800 font-medium block">Present</span>
                <span className="text-xl font-bold font-mono text-emerald-950">{filteredPresentCount}</span>
              </div>
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                <span className="text-xs text-rose-800 font-medium block">Absent</span>
                <span className="text-xl font-bold font-mono text-rose-950">{filteredAbsentCount}</span>
              </div>
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                <span className="text-xs text-amber-800 font-medium block">Late</span>
                <span className="text-xl font-bold font-mono text-amber-950">{filteredLateCount}</span>
              </div>
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                <span className="text-xs text-blue-800 font-medium block">Leave</span>
                <span className="text-xl font-bold font-mono text-blue-950">{filteredLeaveCount}</span>
              </div>
            </div>

            {/* Attendance Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-neutral-50 text-neutral-700 font-semibold border-b border-neutral-200">
                  <tr>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Class / Section</th>
                    <th className="py-3 px-4">Marked By</th>
                    <th className="py-3 px-4">Remarks / Explanation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {filteredAttendance.length > 0 ? (
                    filteredAttendance.map((rec, idx) => (
                      <tr key={`att-row-${rec.id || rec.date || 'item'}-${idx}`} className="hover:bg-neutral-50">
                        <td className="py-3 px-4 font-mono font-medium text-neutral-900">{rec.date}</td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                              rec.status === 'Present'
                                ? 'bg-emerald-50 text-emerald-800'
                                : rec.status === 'Absent'
                                ? 'bg-rose-50 text-rose-800'
                                : rec.status === 'Late'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-blue-50 text-blue-800'
                            }`}
                          >
                            {rec.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-neutral-600">
                          {rec.class_name} {rec.section ? `(${rec.section})` : ''}
                        </td>
                        <td className="py-3 px-4 text-neutral-600">{rec.marked_by || 'Headmaster'}</td>
                        <td className="py-3 px-4 text-neutral-500">{rec.remarks || 'Regular daily register entry'}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-neutral-500 italic">
                        Not available in the database for the selected date range.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-neutral-400 italic">
              Note: Attendance records are authoritative institutional registers and cannot be altered by students or parents.
            </p>
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 4: RESULTS                                       */}
        {/* ==================================================== */}
        {activeTab === 'results' && (
          <div className="space-y-6">
            {results.length > 0 ? (
              results.map((res, idx) => (
                <div
                  key={`res-card-${res.id || 'item'}-${idx}`}
                  className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
                    <div>
                      <h3 className="text-base font-bold text-neutral-900 font-display">{res.exam_title}</h3>
                      <div className="flex items-center gap-2 text-xs text-neutral-500 mt-1">
                        <span>
                          Total Marks:{' '}
                          <strong className="font-mono text-neutral-800">
                            {res.obtained_marks}/{res.total_marks}
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Percentage: <strong className="font-mono text-neutral-800">{res.percentage}%</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Overall Grade: <strong className="text-emerald-800 font-bold">{res.overall_grade}</strong>
                        </span>
                      </div>
                    </div>

                    <button
                      onClick={() => setPrintingResult(res)}
                      className="px-4 py-2 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-lg flex items-center gap-1.5 self-start sm:self-auto cursor-pointer shadow-xs"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print Detailed Marks Certificate (DMC)</span>
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-neutral-50 text-neutral-700 font-semibold border-b border-neutral-200">
                        <tr>
                          <th className="py-2.5 px-4">Subject</th>
                          <th className="py-2.5 px-4 text-center">Max Marks</th>
                          <th className="py-2.5 px-4 text-center">Obtained Marks</th>
                          <th className="py-2.5 px-4 text-center">Grade</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-neutral-200">
                        {res.subjects.map((sub, sIdx) => (
                          <tr key={`res-sub-${idx}-${sIdx}-${sub.subject_name}`} className="hover:bg-neutral-50">
                            <td className="py-2.5 px-4 font-semibold text-neutral-900">{sub.subject_name}</td>
                            <td className="py-2.5 px-4 text-center font-mono text-neutral-600">{sub.total_marks}</td>
                            <td className="py-2.5 px-4 text-center font-mono font-bold text-neutral-900">
                              {sub.obtained_marks}
                            </td>
                            <td className="py-2.5 px-4 text-center font-bold text-emerald-900">{sub.grade}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="bg-neutral-50 p-4 rounded-xl border border-neutral-200 text-xs">
                    <strong>Faculty Remarks:</strong> {res.remarks || 'Satisfactory academic evaluation.'}
                  </div>
                </div>
              ))
            ) : (
              <div className="bg-white rounded-2xl border border-neutral-200 p-8 text-center text-neutral-500">
                <Award className="w-8 h-8 text-neutral-400 mx-auto mb-2" />
                <h4 className="text-sm font-bold text-neutral-900">No Examination Results Published</h4>
                <p className="text-xs mt-1">Not available in the database for the current academic session.</p>
              </div>
            )}
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 5: FEES & ONLINE PAYMENTS                        */}
        {/* ==================================================== */}
        {activeTab === 'fees' && (
          <div className="space-y-6">
            {/* Outstanding Fee Summary Banner */}
            <div className="bg-gradient-to-br from-neutral-900 to-neutral-950 text-white rounded-2xl p-6 sm:p-8 shadow-md border border-neutral-800">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                    <ShieldCheck className="w-4 h-4" />
                    <span>Official Fee Account &middot; Shawan School &amp; College</span>
                  </div>
                  <h3 className="text-2xl sm:text-3xl font-extrabold font-display tracking-tight text-white">
                    PKR {(feeSummary?.total_outstanding ?? totalPendingFee).toLocaleString()}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                    <span>
                      Current Month:{' '}
                      <strong className="text-neutral-200 font-mono">
                        PKR {(feeSummary?.current_month_fee ?? 0).toLocaleString()}
                      </strong>
                    </span>
                    <span aria-hidden="true">&middot;</span>
                    <span>
                      Previous Balance:{' '}
                      <strong className="text-neutral-200 font-mono">
                        PKR {(feeSummary?.previous_balance ?? 0).toLocaleString()}
                      </strong>
                    </span>
                    {feeSummary && feeSummary.late_fee_fine > 0 && (
                      <>
                        <span aria-hidden="true">&middot;</span>
                        <span className="text-rose-400 font-semibold">
                          Late Fine: PKR {feeSummary.late_fee_fine.toLocaleString()}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">&middot;</span>
                    <span>
                      Next Due Date:{' '}
                      <strong className="text-neutral-200 font-mono">
                        {feeSummary?.next_due_date || 'On Schedule'}
                      </strong>
                    </span>
                  </div>
                </div>

                {payActionError && (
                  <p role="alert" className="text-xs font-medium text-rose-300 sm:text-right">{payActionError}</p>
                )}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleOpenPayModal()}
                    disabled={payVoucherLoading || (feeSummary?.total_outstanding ?? totalPendingFee) <= 0}
                    aria-busy={payVoucherLoading}
                    className="min-h-[44px] px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-neutral-800 disabled:text-neutral-500 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-bold rounded-xl flex items-center justify-center gap-2 shadow-xs transition-colors cursor-pointer"
                  >
                    {payVoucherLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
                    <span>{payVoucherLoading ? 'Loading Outstanding Dues...' : (feeSummary?.total_outstanding ?? totalPendingFee) > 0 ? 'Pay Outstanding Dues' : 'Dues Cleared'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => loadPaymentData(selectedStudentId)}
                    className="min-h-[44px] px-4 py-2.5 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 hover:text-white text-xs font-semibold rounded-xl flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Fee Vouchers Table */}
            <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
                <div>
                  <h3 className="text-base font-bold text-neutral-900 font-display">Academic Fee Vouchers</h3>
                  <p className="text-xs text-neutral-500">
                    Monthly tuition dues, laboratory charges, and individual challan slips for {student?.full_name}.
                  </p>
                </div>
                <div className="text-xs font-mono text-neutral-500">
                  Total Vouchers: <strong>{fees.length}</strong>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-neutral-50 text-neutral-700 font-semibold border-b border-neutral-200">
                    <tr>
                      <th className="py-3 px-4">Fee Month</th>
                      <th className="py-3 px-4">Total Amount</th>
                      <th className="py-3 px-4">Paid Amount</th>
                      <th className="py-3 px-4">Remaining Balance</th>
                      <th className="py-3 px-4">Due Date</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {fees.length > 0 ? (
                      fees.map((f, idx) => (
                        <tr key={`fee-row-${f.id || 'item'}-${idx}`} className="hover:bg-neutral-50">
                          <td className="py-3 px-4 font-bold text-neutral-900">
                            {f.fee_month} {f.year}
                          </td>
                          <td className="py-3 px-4 font-mono">PKR {f.total_amount.toLocaleString()}</td>
                          <td className="py-3 px-4 font-mono text-emerald-800 font-bold">
                            PKR {f.paid_amount.toLocaleString()}
                            {(f.refund_history || []).length > 0 && (
                              <span
                                className="mt-1 block text-[10px] font-semibold text-rose-700"
                                title={(f.refund_history || []).map(refund => refund.reason).join(' · ')}
                              >
                                Refunded: PKR {(f.refund_history || []).reduce((sum, refund) => sum + Number(refund.amount || 0), 0).toLocaleString()}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-rose-800 font-bold">
                            PKR {f.pending_amount.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 font-mono text-neutral-600">{f.due_date}</td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                f.status === 'Paid'
                                  ? 'bg-emerald-50 text-emerald-800'
                                  : f.status === 'Partial'
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'bg-rose-50 text-rose-800'
                              }`}
                            >
                              {f.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {f.pending_amount > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenPayModal(f)}
                                  className="px-3 py-1 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-600 rounded-md cursor-pointer transition-colors"
                                >
                                  Pay Now
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setPrintingFee(f)}
                                className="px-3 py-1 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md cursor-pointer transition-colors"
                              >
                                Print Challan
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-neutral-500 italic">
                          No fee vouchers found for this student.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Payment History & Verified Receipts */}
            <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
                <div>
                  <h3 className="text-base font-bold text-neutral-900 font-display">
                    Payment Ledger &amp; Official Receipts
                  </h3>
                  <p className="text-xs text-neutral-500">
                    Real-time transaction history across online payment gateway, bank transfers, and office deposits.
                  </p>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-neutral-500">
                  <Receipt className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Verified receipts stamped with official authority</span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-neutral-50 text-neutral-700 font-semibold border-b border-neutral-200">
                    <tr>
                      <th className="py-3 px-4">Payment Ref</th>
                      <th className="py-3 px-4">Receipt No</th>
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Method</th>
                      <th className="py-3 px-4">Amount Paid</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Official Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {paymentHistory.length > 0 ? (
                      paymentHistory.map((p, idx) => (
                        <tr key={`p-hist-${p.id || idx}`} className="hover:bg-neutral-50">
                          <td className="py-3 px-4 font-mono font-bold text-neutral-900">
                            {p.payment_reference}
                          </td>
                          <td className="py-3 px-4 font-mono text-neutral-700">
                            {p.receipt_no || (
                              <span className="text-amber-700 italic">Awaiting Verification</span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-neutral-600">{p.date}</td>
                          <td className="py-3 px-4">
                            <span className="font-semibold text-neutral-800">
                              {p.method}
                              {p.gateway_provider ? ` (${p.gateway_provider})` : ''}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-emerald-800">
                            PKR {p.amount.toLocaleString()}
                            {(p.refunded_amount || 0) > 0 && (
                              <span className="mt-1 block text-[10px] font-semibold text-rose-700">
                                Refunded: PKR {Number(p.refunded_amount || 0).toLocaleString()}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                                p.status === 'Refunded'
                                  ? 'bg-rose-50 text-rose-800'
                                  : p.status === 'Partially Refunded'
                                  ? 'bg-amber-50 text-amber-800'
                                  : p.status === 'Paid' || p.verification_status === 'Verified'
                                  ? 'bg-emerald-50 text-emerald-800'
                                  : p.status === 'Rejected' || p.verification_status === 'Rejected'
                                  ? 'bg-rose-50 text-rose-800'
                                  : 'bg-amber-50 text-amber-800'
                              }`}
                            >
                              {p.verification_status === 'Pending' ? 'Pending Verification' : p.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            {p.status === 'Paid' || p.verification_status === 'Verified' ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setViewingReceiptPayment(p);
                                }}
                                className="px-3 py-1 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md cursor-pointer transition-colors"
                              >
                                View Receipt
                              </button>
                            ) : p.status === 'Rejected' || p.verification_status === 'Rejected' ? (
                              <div className="flex flex-col items-end gap-2">
                                <span className="text-[11px] text-rose-600 italic text-right" title={p.rejection_reason}>
                                  Rejected: {p.rejection_reason || 'Slip mismatch'}
                                </span>
                                <label className="inline-flex cursor-pointer items-center rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100">
                                  {reuploadingPaymentId === p.id ? 'Uploading…' : 'Upload Missing / Correct Slip'}
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
                                    disabled={reuploadingPaymentId !== null}
                                    className="sr-only"
                                    onChange={async event => {
                                      const file = event.currentTarget.files?.[0];
                                      event.currentTarget.value = '';
                                      if (!file) return;
                                      if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.type) || file.size <= 0 || file.size > 5 * 1024 * 1024) {
                                        setPayActionError('Choose a JPG, PNG, WebP or PDF slip smaller than 5 MB.');
                                        return;
                                      }
                                      setPayActionError(null);
                                      setReuploadingPaymentId(p.id);
                                      try {
                                        const dataUrl = await new Promise<string>((resolve, reject) => {
                                          const reader = new FileReader();
                                          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unable to read the selected slip.'));
                                          reader.onerror = () => reject(new Error('Unable to read the selected slip.'));
                                          reader.readAsDataURL(file);
                                        });
                                        const uploaded = await api.uploadFile(dataUrl, file.name, p.student_id);
                                        await api.attachRejectedPaymentSlip(p.id, uploaded.url);
                                        await loadPaymentData(p.student_id);
                                        setPayActionError('Slip uploaded successfully. Your payment is now pending admin verification.');
                                      } catch (error: unknown) {
                                        setPayActionError(error instanceof Error ? error.message : 'Replacement slip upload failed.');
                                      } finally {
                                        setReuploadingPaymentId(null);
                                      }
                                    }}
                                  />
                                </label>
                              </div>
                            ) : (
                              <span className="text-[11px] text-neutral-400 italic">
                                Verification in progress
                              </span>
                            )}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-neutral-500 italic">
                          No previous payment records found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 6: TIMETABLE                                     */}
        {/* ==================================================== */}
        {user?.role === 'student' && activeTab === 'homework' && (
          <section className="bg-white rounded-2xl border border-neutral-200 p-4 sm:p-7 shadow-xs space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h3 className="text-lg font-bold text-neutral-900">My Homework</h3><p className="text-sm text-neutral-500">Assignments for {student?.class_name || 'your class'} · Section {student?.section || 'A'}</p></div>
              <button type="button" onClick={() => refreshHomework()} disabled={homeworkLoading} className="inline-flex items-center gap-2 rounded-xl border border-neutral-200 px-3 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"><RefreshCw className="w-3.5 h-3.5" /> Refresh</button>
            </div>
            {homeworkSubmissionMessages.__load && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">{homeworkSubmissionMessages.__load}</p>}
            {homeworkLoading ? (
              <p className="rounded-xl bg-neutral-50 p-4 text-sm text-neutral-500">Loading class homework...</p>
            ) : homeworkError ? (
              <p role="alert" className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{homeworkError}</p>
            ) : homeworkItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-300 p-8 text-center">
                <BookOpen className="mx-auto mb-2 h-8 w-8 text-neutral-300" />
                <p className="font-semibold text-neutral-700">No homework posted</p>
                <p className="mt-1 text-sm text-neutral-500">New assignments from your teachers will appear here.</p>
              </div>
            ) : (
              <div className="grid gap-3">
                {homeworkItems.map(item => {
                  const homeworkId = item.homework_id || item.id;
                  const overdue = item.due_date && new Date(`${item.due_date}T23:59:59+05:00`) < new Date();
                  const submission = homeworkSubmissionResults[homeworkId];
                  return (
                    <article key={homeworkId} className="rounded-xl border border-neutral-200 p-4 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">{item.subject}</p>
                          <h4 className="mt-1 font-bold text-neutral-900">{item.title}</h4>
                        </div>
                        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${overdue ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'}`}>
                          {overdue ? 'Past due' : 'Due ' + item.due_date}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-neutral-700">{item.description}</p>
                      {item.instructions && <p className="rounded-lg bg-neutral-50 p-3 text-xs text-neutral-600"><strong>Instructions:</strong> {item.instructions}</p>}
                      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-neutral-100 pt-2 text-xs text-neutral-500">
                        <span>Teacher: {item.teacher_name || 'School faculty'}</span>
                        <span>Assigned: {item.assigned_date || '—'}</span>
                        {typeof item.total_marks === 'number' && <span>Total marks: {item.total_marks}</span>}
                      </div>
                      {user?.role === 'student' && (
                        <div className="space-y-2 border-t border-neutral-100 pt-3">
                          {submission && (
                            <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
                              <strong>{submission.status === 'Reviewed' ? 'Reviewed' : 'Submitted'}</strong>
                              <p className="mt-1 text-xs">{submission.is_late ? 'Submitted after the due date.' : 'Submission is on time.'}</p>
                              {submission.status === 'Reviewed'
                                ? <p className="mt-1">Marks: {submission.marks_awarded ?? '—'} / {item.total_marks ?? 10}</p>
                                : <p className="mt-1 text-xs">You can update your answer until your teacher reviews it.</p>}
                              {submission.teacher_feedback && <p className="mt-1 text-xs">Teacher feedback: {submission.teacher_feedback}</p>}
                            </div>
                          )}
                          {submission?.status !== 'Reviewed' && (
                            <>
                              <label className="block text-xs font-semibold text-neutral-700" htmlFor={`homework-answer-${homeworkId}`}>
                                {submission ? 'Update your answer' : 'Your answer'}
                              </label>
                              <textarea
                                id={`homework-answer-${homeworkId}`}
                                value={homeworkAnswers[homeworkId] || ''}
                                onChange={event => setHomeworkAnswers(prev => ({ ...prev, [homeworkId]: event.target.value }))}
                                maxLength={12000}
                                rows={4}
                                placeholder="Write your homework answer here..."
                                className="w-full rounded-xl border border-neutral-200 p-3 text-sm focus:border-emerald-600 focus:outline-none"
                              />
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] text-neutral-400">{(homeworkAnswers[homeworkId] || '').length}/12000 characters</span>
                                <button
                                  type="button"
                                  disabled={homeworkSubmittingId !== null || !homeworkId}
                                  onClick={() => handleHomeworkSubmit(homeworkId)}
                                  className="rounded-lg bg-emerald-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
                                >
                                  {homeworkSubmittingId === homeworkId ? 'Submitting...' : submission ? 'Update Submission' : 'Submit Homework'}
                                </button>
                              </div>
                            </>
                          )}
                          {homeworkSubmissionMessages[homeworkId] && <p role={homeworkSubmissionErrorIds[homeworkId] ? 'alert' : 'status'} className={`text-xs ${homeworkSubmissionErrorIds[homeworkId] ? 'text-rose-700' : 'text-emerald-700'}`}>{homeworkSubmissionMessages[homeworkId]}</p>}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}



        {user?.role === 'student' && activeTab === 'timetable' && (
          <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
              <div>
                <h3 className="text-base font-bold text-neutral-900 font-display">
                  Weekly Class Timetable & Room Allocation
                </h3>
                <p className="text-xs text-neutral-500">
                  Schedule for {student?.class_name} ({student?.section})
                </p>
              </div>

              {/* Day filter selector */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 text-xs">
                {['all', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(day => (
                  <button
                    key={day}
                    onClick={() => setTimetableDayFilter(day)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                      timetableDayFilter === day
                        ? 'bg-emerald-900 text-white'
                        : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200'
                    }`}
                  >
                    {day === 'all' ? 'All Week' : day.substring(0, 3)}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-neutral-50 text-neutral-700 font-semibold border-b border-neutral-200">
                  <tr>
                    <th className="py-3 px-4">Day</th>
                    <th className="py-3 px-4">Time Slot</th>
                    <th className="py-3 px-4">Subject</th>
                    <th className="py-3 px-4">Teacher</th>
                    <th className="py-3 px-4">Room / Classroom</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {filteredTimetable.length > 0 ? (
                    filteredTimetable.map((tt, idx) => (
                      <tr key={`tt-row-${tt.id || 'item'}-${idx}`} className="hover:bg-neutral-50">
                        <td className="py-3 px-4 font-bold text-neutral-900">{tt.day}</td>
                        <td className="py-3 px-4 font-mono text-neutral-700">
                          {tt.start_time} - {tt.end_time}
                        </td>
                        <td className="py-3 px-4 font-semibold text-emerald-950">{tt.subject}</td>
                        <td className="py-3 px-4 text-neutral-600">{tt.teacher_name}</td>
                        <td className="py-3 px-4 text-neutral-500">{tt.room}</td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-neutral-500 italic">
                        Not available in the database for the selected day.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 7: ANNOUNCEMENTS / NOTICES                       */}
        {/* ==================================================== */}
        {activeTab === 'notices' && (
          <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-4">
            <h3 className="text-base font-bold text-neutral-900 font-display mb-2">Official Student Circulars</h3>
            <p className="text-xs text-neutral-500 mb-4">
              Institutional notices issued by the administration for students and guardians.
            </p>

            <div className="space-y-3">
              {announcements.length > 0 ? (
                announcements.map((ann, idx) => (
                  <div key={`ann-card-${ann.id || 'item'}-${idx}`} className="p-4 rounded-xl bg-neutral-50 border border-neutral-200 space-y-1.5">
                    <div className="flex items-center gap-2 text-xs text-neutral-500">
                      <span className="font-semibold text-emerald-900">{ann.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ann.date}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Priority: <strong>{ann.priority}</strong>
                      </span>
                    </div>
                    <h4 className="text-sm font-bold text-neutral-900">{ann.title}</h4>
                    <p className="text-xs text-neutral-600 leading-relaxed">{ann.content}</p>
                    {['student', 'parent'].includes(user?.role || '') && (
                      <div className="pt-2">
                        {acknowledgedNoticeIds.has(ann.id) ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700"><CheckCheck size={14} /> Acknowledged</span>
                        ) : (
                          <button type="button" onClick={() => handleAcknowledgeNotice(ann.id)} disabled={acknowledgingNoticeId !== null} className="rounded-lg bg-emerald-900 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                            {acknowledgingNoticeId === ann.id ? 'Saving…' : 'I have read this notice'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              ) : (
                <div className="p-8 text-center text-neutral-500 italic">Not available in the database.</div>
              )}
            </div>
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 8: NOTIFICATIONS (REAL MONGODB)                  */}
        {/* ==================================================== */}
        {activeTab === 'notifications' && (
          <div className="bg-white rounded-2xl border border-neutral-200 p-6 sm:p-8 shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-neutral-200">
              <div>
                <h3 className="text-base font-bold text-neutral-900 font-display">System Notifications</h3>
                <p className="text-xs text-neutral-500">
                  Institutional alerts, fee reminders, and academic notifications stored in MongoDB.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadNotifications()}
                  disabled={notifLoading}
                  className="px-3 py-1.5 text-xs font-semibold text-neutral-600 bg-neutral-100 hover:bg-neutral-200 rounded-lg flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${notifLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllNotificationsRead}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-lg flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>Mark All Read</span>
                  </button>
                )}
              </div>
            </div>

            {notifications.length > 0 ? (
              <div className="space-y-3">
                {notifications.map((notif, idx) => (
                  <div
                    key={`notif-card-${notif.id || notif._id || 'item'}-${idx}`}
                    className={`p-4 rounded-xl border transition-all flex items-start justify-between gap-4 ${
                      notif.read ? 'bg-neutral-50 border-neutral-200' : 'bg-emerald-50/50 border-emerald-200 shadow-xs'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-[11px] text-neutral-500">
                        <span className="font-semibold text-emerald-900">{notif.category || 'Notification'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{notif.created_at ? new Date(notif.created_at).toLocaleString() : 'Recent'}</span>
                        {!notif.read && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-800 text-white">
                            New
                          </span>
                        )}
                      </div>
                      <h4 className="text-sm font-bold text-neutral-900">{notif.title}</h4>
                      <p className="text-xs text-neutral-600 leading-relaxed">{notif.message}</p>
                    </div>

                    {!notif.read && (
                      <button
                        type="button"
                        onClick={() => handleMarkNotificationRead(notif.id || notif._id)}
                        className="px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:text-emerald-950 hover:bg-emerald-100 rounded-lg cursor-pointer shrink-0 transition-colors"
                      >
                        Mark Read
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-12 text-center text-neutral-500 space-y-2">
                <Bell className="w-8 h-8 text-neutral-300 mx-auto" />
                <p className="text-xs font-medium">No notifications found in the database.</p>
              </div>
            )}
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB: MY INQUIRIES & OFFICIAL RESPONSES (PARENT)      */}
        {/* ==================================================== */}
        {activeTab === 'inquiries' && (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-neutral-200 p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-neutral-900 font-display flex items-center gap-2">
                  <MessageSquareText className="w-5 h-5 text-emerald-800" />
                  <span>Official Inquiries &amp; School Replies</span>
                </h3>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Direct official communications between verified parents and Shawan School &amp; College administration.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => loadParentInquiries()}
                  disabled={inquiriesLoading}
                  className="px-3.5 py-2 text-xs font-semibold text-neutral-700 bg-white hover:bg-neutral-50 border border-neutral-300 rounded-xl shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-neutral-500 ${inquiriesLoading ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowNewInquiryModal(true);
                    setInquirySubmitSuccess(null);
                  }}
                  className="px-4 py-2 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 rounded-xl shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Submit New Inquiry</span>
                </button>
              </div>
            </div>

            {inquirySubmitSuccess && (
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-950 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">Inquiry Submitted Successfully!</p>
                  <p className="text-emerald-800 text-[11px]">
                    Your inquiry has been assigned reference ID: <strong className="font-mono">{inquirySubmitSuccess}</strong>. The administrative office will review your request.
                  </p>
                </div>
              </div>
            )}

            {inquiriesError && (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-800 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{inquiriesError}</span>
              </div>
            )}

            {/* Inquiries List */}
            <div className="space-y-4">
              {parentInquiries.map((inq: any) => {
                const replies = inq.replies || [];
                return (
                  <div
                    key={inq.id || inq._id}
                    className="bg-white rounded-2xl border border-neutral-200 shadow-xs p-5 sm:p-6 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-neutral-100 pb-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold text-xs px-2.5 py-1 rounded-md bg-neutral-100 border border-neutral-200 text-neutral-800">
                          {inq.reference_no || 'INQ-REF'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopyInquiryRef(inq.reference_no)}
                          className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-neutral-800 cursor-pointer"
                          title="Copy reference number"
                        >
                          <Copy className="w-3 h-3" />
                          <span>{copiedInquiryRef === inq.reference_no ? 'Copied' : 'Copy'}</span>
                        </button>

                        {inq.status === 'Pending' && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                            Pending Review
                          </span>
                        )}
                        {inq.status === 'Processing' && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-200">
                            Processing
                          </span>
                        )}
                        {inq.status === 'Awaiting Admin Approval' && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-purple-50 text-purple-800 border border-purple-200">
                            Under Executive Review
                          </span>
                        )}
                        {inq.status === 'Replied' && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                            Official Reply Received
                          </span>
                        )}
                        {inq.status === 'Resolved' && (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-neutral-100 text-neutral-800 border border-neutral-300">
                            Resolved
                          </span>
                        )}
                      </div>

                      <span className="text-[11px] text-neutral-400 font-mono">
                        Submitted: {formatInquiryTimestamp(inq.created_at)}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <h4 className="text-xs font-bold text-neutral-900">
                        Subject: {inq.subject}
                      </h4>
                      <p className="text-xs text-neutral-700 bg-neutral-50 p-3.5 rounded-xl border border-neutral-200 whitespace-pre-wrap leading-relaxed">
                        {inq.message}
                      </p>
                    </div>

                    {/* Official Replies Section */}
                    <div className="border-t border-neutral-100 pt-3 space-y-2.5">
                      <h5 className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
                        <MessageSquareText className="w-3.5 h-3.5 text-emerald-700" />
                        <span>Official Administrative Responses</span>
                      </h5>

                      {replies.length > 0 ? (
                        <div className="space-y-2">
                          {replies.map((reply: any, rIdx: number) => (
                            <div
                              key={rIdx}
                              className="p-4 bg-emerald-50/70 border border-emerald-200/80 rounded-xl text-xs space-y-1.5"
                            >
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-bold text-emerald-950">
                                  {reply.sender_name || reply.sent_by || 'Shawan School & College Administration'}
                                </span>
                                <span className="text-neutral-500 font-mono">
                                  {formatInquiryTimestamp(reply.created_at || reply.sent_at, true)}
                                </span>
                              </div>
                              <p className="text-neutral-900 whitespace-pre-wrap leading-relaxed">
                                {reply.message}
                              </p>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="p-3 bg-neutral-50 rounded-xl text-[11px] text-neutral-500 italic">
                          Your inquiry is queued with the administration office. Once reviewed and approved by school officials, the response will appear here.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {!inquiriesLoading && parentInquiries.length === 0 && (
                <div className="bg-white rounded-2xl border border-dashed border-neutral-300 p-10 text-center text-xs text-neutral-500 space-y-2">
                  <MessageSquareText className="w-9 h-9 text-neutral-300 mx-auto" />
                  <p className="font-semibold text-neutral-700">No Inquiries Submitted Yet</p>
                  <p className="text-neutral-400">
                    Use the button above to ask questions regarding your child&apos;s fees, academic progress, or admissions.
                  </p>
                </div>
              )}
            </div>

            {/* Submit New Inquiry Modal */}
            {showNewInquiryModal && (
              <div
                className="fixed inset-0 z-50 bg-neutral-950/60 backdrop-blur-xs flex items-center justify-center p-4"
                onClick={() => setShowNewInquiryModal(false)}
              >
                <div
                  className="bg-white rounded-2xl border border-neutral-200 max-w-lg w-full p-6 shadow-xl space-y-4"
                  onClick={e => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between border-b border-neutral-200 pb-3">
                    <h3 className="text-sm font-bold text-neutral-900 flex items-center gap-2">
                      <Send className="w-4 h-4 text-emerald-800" />
                      <span>Submit Official Inquiry</span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => setShowNewInquiryModal(false)}
                      className="p-1 text-neutral-400 hover:text-neutral-600 rounded-lg cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <form onSubmit={handleSubmitInquiry} className="space-y-4">
                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">
                        Inquiry Subject *
                      </label>
                      <select
                        value={newInquirySubject}
                        onChange={e => setNewInquirySubject(e.target.value)}
                        className="w-full text-xs py-2 px-3 bg-neutral-50 border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-700"
                      >
                        <option value="Fee Structure & Concession">Fee Structure &amp; Concession</option>
                        <option value="Admission Inquiry">Admission Inquiry</option>
                        <option value="Verification of Records">Verification of Records</option>
                        <option value="General Question">General Academic Question</option>
                      </select>
                    </div>

                    {linkedStudents.length > 0 && (
                      <div>
                        <label className="block text-xs font-semibold text-neutral-700 mb-1">
                          Regarding Linked Child (Optional)
                        </label>
                        <select
                          value={newInquiryChildId}
                          onChange={e => setNewInquiryChildId(e.target.value)}
                          className="w-full text-xs py-2 px-3 bg-neutral-50 border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-700"
                        >
                          <option value="">All / General Parent Inquiry</option>
                          {linkedStudents.map(child => (
                            <option key={child.id} value={child.id}>
                              {child.full_name} ({child.class_name || 'Class'} · Roll: {child.roll_no})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="block text-xs font-semibold text-neutral-700 mb-1">
                        Inquiry Details *
                      </label>
                      <textarea
                        rows={4}
                        required
                        placeholder="Please state your inquiry clearly. If inquiring about monthly fees, include the billing month."
                        value={newInquiryMessage}
                        onChange={e => setNewInquiryMessage(e.target.value)}
                        className="w-full text-xs p-3 bg-white border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-700 leading-relaxed"
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-100">
                      <button
                        type="button"
                        onClick={() => setShowNewInquiryModal(false)}
                        className="px-4 py-2 text-xs font-semibold text-neutral-600 hover:bg-neutral-100 rounded-xl cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={submittingInquiry || !newInquiryMessage.trim()}
                        className="px-5 py-2 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-xl shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{submittingInquiry ? 'Submitting...' : 'Send Inquiry'}</span>
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================================================== */}
        {/* TAB 9: PORTAL AI ASSISTANT                           */}
        {/* ==================================================== */}
        {activeTab === 'ai' && (
          <div className="bg-white rounded-2xl border border-neutral-200 p-4 sm:p-8 shadow-xs space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-neutral-200">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-emerald-900 text-white flex items-center justify-center shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-neutral-900 font-display">
                    {user?.role === 'parent' ? 'Parent Portal AI Assistant' : 'Student Academic AI Assistant'}
                  </h3>
                  <p className="text-xs text-neutral-500">
                    Grounded in verified institutional records with role-isolated privacy protection.
                  </p>
                </div>
              </div>
            </div>

            {/* Suggested Quick Prompts */}
            <div>
              <span className="text-xs font-semibold text-neutral-500 block mb-2">
                Suggested Inquiries:
              </span>
              <div className="flex flex-wrap gap-2">
                {(user?.role === 'parent'
                  ? [
                      'Show my children attendance',
                      'Which of my children have low attendance?',
                      'Which fees are pending across my children?',
                      'Show latest examination results',
                      'Show class timetable',
                    ]
                  : [
                      'What is my attendance percentage?',
                      'When was I absent?',
                      'What are my latest examination results?',
                      'What is my fee balance?',
                      'When is my next class?',
                      'What announcements are there?',
                    ]
                ).map((prompt, i) => (
                  <button
                    key={`quick-prompt-${i}`}
                    type="button"
                    onClick={() => handleSendPortalAi(prompt)}
                    disabled={portalAiLoading}
                    className="min-h-[34px] px-3 py-1.5 text-xs font-medium bg-neutral-50 hover:bg-emerald-50 text-neutral-700 hover:text-emerald-900 border border-neutral-200 hover:border-emerald-300 rounded-xl cursor-pointer transition-colors disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>

            {/* Chat History Container */}
            <div className="space-y-4 max-h-[520px] overflow-y-auto p-3 sm:p-5 rounded-2xl bg-neutral-50 border border-neutral-200">
              {portalAiMessages.map((msg, idx) => (
                <div
                  key={`chat-msg-${idx}`}
                  className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`${
                      msg.sender === 'user'
                        ? 'max-w-[90%] sm:max-w-[75%] px-4 py-3 rounded-2xl bg-emerald-900 text-white rounded-br-xs text-xs sm:text-sm'
                        : 'w-full sm:max-w-[92%] p-4 sm:p-5 rounded-2xl bg-white border border-neutral-200 text-neutral-800 rounded-bl-xs shadow-2xs space-y-3'
                    }`}
                  >
                    {msg.sender === 'user' ? (
                      <div className="whitespace-pre-wrap leading-relaxed break-words">{msg.text}</div>
                    ) : (
                      <AiResponseRenderer
                        text={msg.text}
                        showStatusBanner={idx > 0}
                        intentLabel={msg.toolUsed}
                      />
                    )}

                    {/* Disambiguation Candidates Selection Cards */}
                    {msg.disambiguationRequired && msg.candidates && msg.candidates.length > 0 && (
                      <div className="pt-3 border-t border-neutral-200 space-y-2">
                        <span className="text-xs font-bold text-amber-900 block">
                          Multiple linked children matched &mdash; select child:
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {msg.candidates.map((candidate, cIdx) => (
                            <button
                              key={`candidate-chip-${candidate.id || candidate.admission_no || 'c'}-${cIdx}`}
                              type="button"
                              onClick={() => handleSendPortalAi(`Show records for ${candidate.name}`)}
                              className="min-h-[42px] px-3.5 py-2 rounded-xl text-left text-xs font-bold bg-emerald-50/70 text-emerald-950 border border-emerald-200 hover:bg-emerald-100 cursor-pointer transition-colors"
                            >
                              {candidate.name} <span className="font-normal text-neutral-600">({candidate.class_name})</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {portalAiLoading && (
                <div className="flex items-center gap-2 text-xs text-neutral-600 p-2" role="status" aria-live="polite">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-800 animate-spin" />
                  <span>Verifying your academic records...</span>
                </div>
              )}
            </div>

            {/* AI Query Input Bar */}
            <form
              onSubmit={e => {
                e.preventDefault();
                handleSendPortalAi();
              }}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1"
            >
              <label htmlFor="portal-ai-query-input" className="sr-only">
                Ask Portal AI Assistant
              </label>
              <input
                id="portal-ai-query-input"
                type="text"
                value={portalAiInput}
                onChange={e => setPortalAiInput(e.target.value)}
                placeholder={
                  user?.role === 'parent'
                    ? 'Ask about your children attendance, fees, results, or timetable...'
                    : 'Ask about your attendance, fees, marks, or timetable schedule...'
                }
                disabled={portalAiLoading}
                className="flex-1 min-h-[42px] text-xs sm:text-sm py-2.5 px-4 border border-neutral-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 bg-white"
              />
              <button
                type="submit"
                disabled={portalAiLoading || !portalAiInput.trim()}
                className="min-h-[42px] px-5 py-2.5 bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs sm:text-sm font-bold rounded-xl flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Ask Assistant</span>
              </button>
            </form>
          </div>
        )}
              </div>
</main>

      {/* ==================================================== */}
      {/* ONLINE FEE PAYMENT MODAL                             */}
      {/* ==================================================== */}
      {showPayModal && payingFee && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-neutral-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="relative w-full max-w-lg bg-white rounded-2xl border border-neutral-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-200 bg-neutral-900 text-white">
              <div>
                <h3 className="text-sm sm:text-base font-bold font-display flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-emerald-400" />
                  <span>Fee Payment &middot; {payingFee.fee_month} {payingFee.year}</span>
                </h3>
                <p className="text-[11px] text-neutral-300">
                  Student: <strong className="text-white">{payingFee.student_name}</strong> &middot; Class: {payingFee.class_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPayModal(false)}
                className="p-1.5 text-neutral-400 hover:text-white rounded-lg hover:bg-neutral-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSubmitPayment} className="p-6 space-y-5">
              {payModalError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{payModalError}</span>
                </div>
              )}

              {payModalSuccess && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{payModalSuccess}</span>
                </div>
              )}

              {/* Outstanding Details Box */}
              <div className="p-3.5 bg-neutral-50 rounded-xl border border-neutral-200 flex justify-between items-center text-xs">
                <div>
                  <span className="text-neutral-500 block">Total Voucher Dues:</span>
                  <span className="font-mono text-neutral-800">PKR {payingFee.total_amount.toLocaleString()}</span>
                </div>
                <div className="text-right">
                  <span className="text-neutral-500 block">Remaining Payable:</span>
                  <span className="font-mono font-bold text-rose-700 text-sm">
                    PKR {payingFee.pending_amount.toLocaleString()}
                  </span>
                </div>
              </div>

              {/* Only verified manual deposit submissions are currently supported. */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-neutral-700 block">Payment Method</label>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-semibold text-emerald-950">
                  <Building2 className="mr-2 inline h-4 w-4" /> Bank Transfer / Deposit
                </div>
                <p className="text-[11px] leading-relaxed text-neutral-600">Submit your bank deposit details and slip. The voucher remains unpaid until the school accounts administrator verifies the submission and issues an official receipt.</p>
              </div>

              {/* Option B: Bank Deposit Mode */}
              {payMethod === 'Bank Deposit' && (
                <div className="space-y-3 text-xs">
                  {/* Official School Bank Accounts */}
                  <div className="p-3 bg-neutral-50 rounded-xl border border-neutral-200 space-y-2 text-[11px]">
                    <span className="font-bold text-neutral-900 block border-b border-neutral-200 pb-1">Official School Collection Accounts:</span>
                    {(paymentSettings?.bank_accounts || []).filter(account => account.active).length > 0 ? (
                      (paymentSettings?.bank_accounts || []).filter(account => account.active).map(account => (
                        <div key={`${account.bank_name}-${account.account_number}`}>
                          <strong className="text-neutral-900">{account.bank_name}</strong>
                          <span className="block">Account title: {account.account_title}</span>
                          <span className="block font-mono text-neutral-600">Account: {account.account_number}</span>
                          {account.iban && <span className="block font-mono text-neutral-500">IBAN: {account.iban}</span>}
                          {account.branch && <span className="block text-neutral-500">Branch: {account.branch}</span>}
                        </div>
                      ))
                    ) : (
                      <p className="text-amber-800">School bank details are not configured. Contact the accounts office before making a deposit.</p>
                    )}
                    {paymentSettings?.policies.payment_instructions && <p className="border-t border-neutral-200 pt-2 text-neutral-600">{paymentSettings.policies.payment_instructions}</p>}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-neutral-700 block">Deposited Bank</label>
                      <select
                        value={payBankName}
                        onChange={e => setPayBankName(e.target.value)}
                        className="w-full py-2 px-3 rounded-lg border border-neutral-300 text-xs bg-white"
                      >
                        <option value="">Select deposited bank</option>
                        {(paymentSettings?.bank_accounts || []).filter(account => account.active).map(account => (
                          <option key={account.bank_name} value={account.bank_name}>{account.bank_name}</option>
                        ))}
                        <option value="Other Bank / Online Transfer">Other Bank / Transfer</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-neutral-700 block">Deposit Date</label>
                      <input
                        type="date"
                        value={payDepositDate}
                        onChange={e => setPayDepositDate(e.target.value)}
                        className="w-full py-2 px-3 rounded-lg border border-neutral-300 text-xs bg-white font-mono"
                        required
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-semibold text-neutral-700 block">
                      Deposit Slip Reference / Transaction ID:
                    </label>
                    <input
                      type="text"
                      value={payDepositSlipRef}
                      onChange={e => setPayDepositSlipRef(e.target.value)}
                      placeholder="e.g. SLIP-98412 or 12-digit bank ref"
                      className="w-full py-2 px-3 rounded-lg border border-neutral-300 text-xs font-mono bg-white"
                      required
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="text-[11px] font-semibold text-neutral-700 block">
                      Upload Deposit Slip Proof (JPG, PNG, WebP or PDF · max 5 MB):
                    </label>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
                      disabled={paySlipUploading || payModalSubmitting}
                      onChange={async event => {
                        const file = event.currentTarget.files?.[0];
                        if (!file) return;
                        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
                        if (!allowedTypes.includes(file.type)) {
                          setPayModalError('Please choose a JPG, PNG, WebP or PDF deposit slip.');
                          event.currentTarget.value = '';
                          return;
                        }
                        if (file.size <= 0 || file.size > 5 * 1024 * 1024) {
                          setPayModalError('Deposit slip must be smaller than 5 MB.');
                          event.currentTarget.value = '';
                          return;
                        }
                        setPaySlipUploading(true);
                        setPayModalError(null);
                        try {
                          const dataUrl = await new Promise<string>((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => {
                              if (typeof reader.result !== 'string') {
                                reject(new Error('Unable to read the selected deposit slip.'));
                                return;
                              }
                              setPaySlipPreviewUrl(reader.result);
                              setPaySlipPreviewType(file.type);
                              resolve(reader.result);
                            };
                            reader.onerror = () => reject(new Error('Unable to read the selected deposit slip.'));
                            reader.readAsDataURL(file);
                          });
                          const uploaded = await api.uploadFile(dataUrl, file.name, payingFee?.student_id);
                          setPaySlipAttachmentUrl(uploaded.url);
                          setPaySlipFilename(file.name);
                        } catch (error: unknown) {
                          setPayModalError(error instanceof Error ? error.message : 'Deposit slip upload failed.');
                        } finally {
                          setPaySlipUploading(false);
                        }
                      }}
                      className="w-full py-2 px-3 rounded-lg border border-neutral-300 text-xs bg-white"
                    />
                    {paySlipUploading && <p className="text-xs text-emerald-700">Uploading deposit slip securely…</p>}
                    {paySlipFilename && paySlipAttachmentUrl && (
                      <p className="text-xs text-emerald-700">Proof uploaded: {paySlipFilename}</p>
                    )}
                    {paySlipPreviewUrl && (
                      <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-emerald-900">Preview your deposit slip before submitting</p>
                          <span className="text-[10px] text-emerald-800">Check that it is clear and correct</span>
                        </div>
                        {paySlipPreviewType === 'application/pdf' ? (
                          <iframe
                            src={paySlipPreviewUrl}
                            title="Deposit slip preview"
                            className="h-80 w-full rounded-lg border border-neutral-200 bg-white"
                          />
                        ) : (
                          <img
                            src={paySlipPreviewUrl}
                            alt="Selected bank deposit slip preview"
                            className="max-h-80 w-full rounded-lg border border-neutral-200 bg-white object-contain"
                          />
                        )}
                      </div>
                    )}
                    <p className="text-[10px] text-neutral-500">The uploaded file is stored privately. Admin accounts can open image and PDF proofs for verification.</p>
                    <label className="text-[10px] font-medium text-neutral-500 block">Or paste an existing document URL:</label>
                    <input
                      type="url"
                      value={paySlipAttachmentUrl}
                      onChange={e => { setPaySlipAttachmentUrl(e.target.value); setPaySlipFilename(''); setPaySlipPreviewUrl(''); setPaySlipPreviewType(''); }}
                      placeholder="https://..."
                      className="w-full py-2 px-3 rounded-lg border border-neutral-300 text-xs font-mono bg-white"
                    />
                  </div>
                </div>
              )}

              {/* Amount to Pay */}
              <div className="space-y-1">
                <div className="flex justify-between items-center text-xs">
                  <label htmlFor="pay-amount-input" className="font-semibold text-neutral-700">
                    Amount to Pay (PKR):
                  </label>
                  <span className="text-[11px] text-neutral-500">
                    Max: PKR {payingFee.pending_amount.toLocaleString()}
                  </span>
                </div>
                <input
                  id="pay-amount-input"
                  type="number"
                  min={1}
                  max={payingFee.pending_amount}
                  value={payAmount}
                  onChange={e => setPayAmount(e.target.value)}
                  className="w-full py-2 px-3 rounded-lg border border-neutral-300 font-mono font-bold text-sm text-neutral-900 bg-white"
                  required
                />
              </div>

              {/* Parent Phone for SMS */}
              <div className="space-y-1">
                <label className="text-xs font-semibold text-neutral-700 block">
                  Parent Mobile Phone (for Instant SMS Notification):
                </label>
                <input
                  type="text"
                  value={payParentPhone}
                  onChange={e => setPayParentPhone(e.target.value)}
                  placeholder="+92 300 0000000"
                  className="w-full py-2 px-3 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 bg-white"
                  required
                />
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-neutral-200">
                <button
                  type="button"
                  onClick={() => setShowPayModal(false)}
                  disabled={payModalSubmitting}
                  className="px-4 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 border border-neutral-300 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={payModalSubmitting}
                  className="px-5 py-2 text-xs font-bold text-white bg-emerald-900 hover:bg-emerald-800 disabled:opacity-50 rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
                >
                  {payModalSubmitting ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Processing...</span>
                    </>
                  ) : (
                    <>
                      <UploadCloud className="w-3.5 h-3.5" />
                      <span>Submit Slip for Verification</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Official Printable Receipt Modal */}
      {viewingReceiptPayment && (
        <PaymentReceiptModal
          payment={viewingReceiptPayment}
          fee={fees.find(f => f.id === viewingReceiptPayment.fee_id) || null}
          onClose={() => setViewingReceiptPayment(null)}
        />
      )}
    </div>
  );
};
