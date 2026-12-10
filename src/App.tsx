import React, { lazy, Suspense, useState, useEffect } from 'react';
import { RefreshCw, AlertCircle } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { api, buildApiUrl } from './services/api';
import {
  SchoolSettings,
  ClassItem,
  SubjectItem,
  Teacher,
  Announcement,
  SchoolEvent,
  GalleryItem,
} from './types';
import { Navbar } from './components/Navbar';
import { NoticeBanner } from './components/NoticeBanner';
import { HeroSection } from './components/HeroSection';
import { AboutSection } from './components/AboutSection';
import { AcademicsSection } from './components/AcademicsSection';
import { AdmissionsSection } from './components/AdmissionsSection';
import { FacilitiesSection } from './components/FacilitiesSection';
import { TeachersSection } from './components/TeachersSection';
import { FeesSection } from './components/FeesSection';
import { NewsEventsSection } from './components/NewsEventsSection';
import { GallerySection } from './components/GallerySection';
import { ContactLocationSection } from './components/ContactLocationSection';
import { Footer } from './components/Footer';
import { SchoolLoadingScreen } from './components/SchoolLoadingScreen';
const LoginModal = lazy(async () => ({
  default: (await import('./components/LoginModal')).LoginModal,
}));
const StudentPortal = lazy(async () => ({
  default: (await import('./components/StudentPortal')).StudentPortal,
}));
const TeacherPortal = lazy(async () => ({
  default: (await import('./components/TeacherPortal')).TeacherPortal,
}));
const AdminDashboard = lazy(async () => ({
  default: (await import('./components/AdminDashboard')).AdminDashboard,
}));

function PortalLoadingState() {
  return <SchoolLoadingScreen message="Loading your secure portal" />;
}

function getScrollBehavior(): ScrollBehavior {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return 'auto';
  }
  return 'smooth';
}

function SchoolApp() {
  const { user } = useAuth();
  const [currentView, setCurrentView] = useState<'public' | 'portal' | 'admin' | 'teacher'>('public');
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [pendingResetToken, setPendingResetToken] = useState<string | null>(null);
  const [preselectedClass, setPreselectedClass] = useState<string>('Grade 9 - Matric');

  // School Public Data
  const [settings, setSettings] = useState<SchoolSettings | null>(null);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [subjects, setSubjects] = useState<SubjectItem[]>([]);
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [events, setEvents] = useState<SchoolEvent[]>([]);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchPublicData = async () => {
    setLoading(true);
    setLoadError(null);
    let lastErr: any = null;

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const [sets, cls, subs, tchs, anns, evs, gals] = await Promise.all([
          api.getSettings(),
          api.getClasses(),
          api.getSubjects(),
          api.getTeachers(),
          api.getAnnouncements(),
          api.getEvents(),
          api.getGallery(),
        ]);

        if (!sets || typeof sets !== 'object' || !sets.school_name) {
          throw new Error('Invalid school settings payload received from backend.');
        }

        setSettings(sets);
        setClasses(Array.isArray(cls) ? cls : []);
        setSubjects(Array.isArray(subs) ? subs : []);
        setTeachers(Array.isArray(tchs) ? tchs : []);
        setAnnouncements(Array.isArray(anns) ? anns : []);
        setEvents(Array.isArray(evs) ? evs : []);
        setGallery(Array.isArray(gals) ? gals : []);
        setLoading(false);
        return;
      } catch (err: any) {
        lastErr = err;
        const msg = String(err?.message || '');
        const isTransientNetwork =
          err instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg);
        if (isTransientNetwork && attempt < 3) {
          await new Promise(resolve => setTimeout(resolve, 1500));
          continue;
        }
        if (attempt === 0 && /temporarily unavailable/i.test(msg)) {
          try {
            const hRes = await fetch(buildApiUrl('/health'), { credentials: 'include' });
            const hJson = await hRes.json().catch(() => null);
            if (hJson?.connected === true || (hJson?.database?.state === 'connecting' && !hJson?.error)) {
              await new Promise(resolve => setTimeout(resolve, 1500));
              continue;
            }
          } catch {
            // Proceed to diagnostic error handling below
          }
        }
        break;
      }
    }

    let detailedMessage =
      'Unable to load school portal data at this moment. Please check your connection and retry.';
    try {
      const healthRes = await fetch(buildApiUrl('/health'), { credentials: 'include' });
      if (healthRes.status === 404 || (lastErr as any)?.status === 404) {
        detailedMessage =
          'Backend API endpoint not found (HTTP 404). This integrated deployment expects the Express API at the same origin under /api. Check that the backend function and API routes were included in the deployment; do not configure a separate VITE_API_BASE_URL for this setup.';
      } else {
        const healthData = await healthRes.json().catch(() => null);
        if (healthData && healthData.connected === false) {
          if (healthData.error) {
            const errStr = String(healthData.error).toLowerCase();
            if (errStr.includes('bad auth') || errStr.includes('authentication failed')) {
              detailedMessage = 'Database authentication failed. Check the configured database user and credentials in your hosting provider settings; never share credential values.';
            } else if (errStr.includes('timed out') || errStr.includes('whitelisted') || errStr.includes('network') || errStr.includes('enotfound')) {
              detailedMessage = 'The database network is unreachable. Allowlist only the hosting provider outbound IP addresses in MongoDB Atlas; do not open database access to all IP addresses.';
            } else {
              detailedMessage = 'The database connection is unavailable. Verify the database configuration in your hosting provider and retry.';
            }
          } else {
            detailedMessage =
              'Database connection is currently unavailable or still initializing. Please verify MongoDB Atlas connectivity and retry.';
          }
        } else if (lastErr?.message) {
          detailedMessage = 'School data could not be loaded. Please retry; if the issue continues, review the hosting provider server logs.';
        }
      }
    } catch {
      if ((lastErr as any)?.status === 404) {
        detailedMessage =
          'Backend API endpoint not found (HTTP 404). This integrated deployment expects the Express API at the same origin under /api. Check that the backend function and API routes were included in the deployment; do not configure a separate VITE_API_BASE_URL for this setup.';
      } else if (lastErr?.message) {
        detailedMessage = 'School data could not be loaded. Please retry; if the issue continues, review the hosting provider server logs.';
      }
    }

    if (/failed to fetch|networkerror|load failed|network request failed/i.test(detailedMessage)) {
      detailedMessage =
        'Backend connection failed (Failed to fetch). The browser could not communicate with the integrated API at this site’s /api origin. Check the backend deployment and its runtime logs; this setup does not require a separate VITE_API_BASE_URL.';
    } else if (/not allowed to do action/i.test(detailedMessage)) {
      detailedMessage =
        'MongoDB Atlas denied a database read operation. Check that the application database user has the minimum required read/write permissions on the school database only. Do not grant Atlas-wide administrator access.';
    }

    setLoadError(detailedMessage);
    setLoading(false);
  };

  useEffect(() => {
    fetchPublicData();
    if (typeof window !== 'undefined') {
      const pathname = window.location.pathname.replace(/\/+$/, '');
      const searchParams = new URLSearchParams(window.location.search);
      const queryToken = searchParams.get('token') || searchParams.get('reset_token');
      const hashMatch = window.location.hash.match(/(?:token|reset_token)=([a-fA-F0-9]{64})/);
      const detectedToken =
        queryToken && /^[a-fA-F0-9]{64}$/.test(queryToken.trim())
          ? queryToken.trim()
          : hashMatch
          ? hashMatch[1]
          : null;

      const isResetPath = pathname === '/reset-password';

      if (detectedToken) {
        setPendingResetToken(detectedToken);
        setLoginModalOpen(true);
      } else if (isResetPath) {
        // Navigated directly to /reset-password without a valid token
        setPendingResetToken(queryToken ? queryToken.trim() : 'INVALID_NO_TOKEN');
        setLoginModalOpen(true);
      }
    }
  }, []);

  useEffect(() => {
    if (settings || loading || !loadError) return;
    const pollTimer = window.setInterval(async () => {
      try {
        const res = await fetch(buildApiUrl('/health'), { credentials: 'include' });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.connected === true) {
          fetchPublicData();
        }
      } catch {
        // Ignore background poll errors while waiting for database connectivity
      }
    }, 10000);
    return () => window.clearInterval(pollTimer);
  }, [settings, loading, loadError]);

  useEffect(() => {
    // Restore the authenticated user's role portal on refresh and after session changes.
    if (!user) {
      setCurrentView('public');
      return;
    }
    if (['super_admin', 'admin'].includes(user.role)) setCurrentView('admin');
    else if (user.role === 'teacher') setCurrentView('teacher');
    else if (user.role === 'student' || user.role === 'parent') setCurrentView('portal');
    else setCurrentView('public');
  }, [user]);

  const scrollToSection = (sectionId: string) => {
    setCurrentView('public');
    setTimeout(() => {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: getScrollBehavior() });
    }, 80);
  };

  const handleApplyForClass = (className: string) => {
    setPreselectedClass(className);
    scrollToSection('admissions');
  };

  const handleOpenAdmission = () => {
    scrollToSection('admissions');
  };

  const handleNavigateSection = (sectionId: string) => {
    scrollToSection(sectionId);
  };

// Render Student / Parent Portal View
  if (currentView === 'portal') {
    return (
      <Suspense fallback={<PortalLoadingState />}>
        <StudentPortal onBackToWebsite={() => setCurrentView('public')} />
      </Suspense>
    );
  }

  // Render Admin Console View
  if (currentView === 'admin') {
    return (
      <Suspense fallback={<PortalLoadingState />}>
        <AdminDashboard
          onBackToWebsite={() => setCurrentView('public')}
          onRefreshSiteSettings={fetchPublicData}
        />
      </Suspense>
    );
  }

  // Render Teacher Portal View
  if (currentView === 'teacher') {
    return (
      <Suspense fallback={<PortalLoadingState />}>
        <TeacherPortal onBackToWebsite={() => setCurrentView('public')} />
      </Suspense>
    );
  }

  
  if (loading && !settings) {
    return <SchoolLoadingScreen message="Preparing your school workspace" />;
  }

  if (!settings) {
    return (
      <div className="min-h-screen bg-neutral-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-2xl border border-neutral-200 shadow-sm p-6 sm:p-8 max-w-md w-full text-center space-y-4">
          <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center mx-auto">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-neutral-900 font-display">School &amp; College Management System with AI Assistant</h1>
            <p className="text-xs text-neutral-600 mt-1 leading-relaxed">
              {loadError || 'Unable to connect to the institutional server.'}
            </p>
          </div>
          <button
            type="button"
            onClick={fetchPublicData}
            className="min-h-[40px] px-5 py-2.5 bg-emerald-900 hover:bg-emerald-800 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry Connection</span>
          </button>
        </div>
      </div>
    );
  }

  // Render Public Website
  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-neutral-50 flex flex-col text-neutral-900 selection:bg-emerald-900 selection:text-white">
      {/* Keyboard Accessibility Skip Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-4 focus:py-2.5 focus:bg-emerald-950 focus:text-white focus:rounded-xl focus:text-xs focus:font-semibold focus:shadow-lg"
      >
        Skip to main content
      </a>

      {/* Notice Banner */}
      <NoticeBanner
        announcements={announcements}
        onViewNotice={() => handleNavigateSection('news-events')}
      />

      {/* Top Navbar adhering to 3-zone contract */}
      <Navbar
        onOpenLogin={() => setLoginModalOpen(true)}
        onOpenPortal={() => {
          if (!user) {
            setLoginModalOpen(true);
          } else if (['super_admin', 'admin'].includes(user.role)) {
            setCurrentView('admin');
          } else if (user.role === 'teacher') {
            setCurrentView('teacher');
          } else {
            setCurrentView('portal');
          }
        }}
        onOpenAdmission={handleOpenAdmission}
        currentView={currentView}
        setCurrentView={setCurrentView}
      />

      {/* Main Website Sections */}
      <main id="main-content" className="w-full max-w-full overflow-x-clip flex-1">
        {/* 1. Hero */}
        <HeroSection
          settings={settings}
          onApplyClick={handleOpenAdmission}
          onExploreClick={() => handleNavigateSection('about')}
        />

        {/* 2. About & Leadership Message */}
        <AboutSection
          settings={settings}
          onExploreAcademics={() => handleNavigateSection('academics')}
        />

        {/* 3. Academics & Curricula */}
        <AcademicsSection
          classes={classes}
          subjects={subjects}
          onApplyForClass={handleApplyForClass}
        />

        {/* 4. Online Admissions & Tracking */}
        <AdmissionsSection
          classes={classes}
          preselectedClass={preselectedClass}
        />

        {/* 5. Campus Facilities */}
        <FacilitiesSection settings={settings} />

        {/* 6. Faculty & Mentors */}
        <TeachersSection teachers={teachers} />

        {/* 7. Fee Schedule */}
        <FeesSection classes={classes} onOpenAdmission={handleOpenAdmission} />

        {/* 8. News, Circulars & Upcoming Events */}
        <NewsEventsSection announcements={announcements} events={events} />

        {/* 9. Visual Gallery */}
        <GallerySection gallery={gallery} />

        {/* 10. Contact & Verified Google Maps Location */}
        <ContactLocationSection settings={settings} />
      </main>

      {/* Footer */}
      <Footer
        settings={settings}
        onNavigate={handleNavigateSection}
        onOpenPortal={() => {
          if (!user) setLoginModalOpen(true);
          else if (['super_admin', 'admin'].includes(user.role)) setCurrentView('admin');
          else if (user.role === 'teacher') setCurrentView('teacher');
          else setCurrentView('portal');
        }}
      />

      {/* Authentication Modal — loaded only when requested */}
      {loginModalOpen && (
        <Suspense fallback={null}>
          <LoginModal
            isOpen={loginModalOpen}
            initialResetToken={pendingResetToken}
            onClearResetToken={() => setPendingResetToken(null)}
            onClose={() => {
              setLoginModalOpen(false);
              setPendingResetToken(null);
              if (typeof window !== 'undefined' && window.location.pathname.startsWith('/reset-password')) {
                window.history.replaceState({}, document.title, '/');
              }
            }}
            onSuccess={role => {
              if (['super_admin', 'admin'].includes(role)) {
                setCurrentView('admin');
              } else if (role === 'teacher') {
                setCurrentView('teacher');
              } else {
                setCurrentView('portal');
              }
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <SchoolApp />
    </AuthProvider>
  );
}
