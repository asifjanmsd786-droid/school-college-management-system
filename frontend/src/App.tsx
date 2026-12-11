import React, { useState, useEffect } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { api } from './services/api';
import { SchoolSettings, ClassItem, SubjectItem, Teacher, Announcement, SchoolEvent, GalleryItem } from './types';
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
import { LoginModal } from './components/LoginModal';
import { StudentPortal } from './components/StudentPortal';
import { TeacherPortal } from './components/TeacherPortal';
import { AdminDashboard } from './components/AdminDashboard';

function SchoolApp() {
  const { user } = useAuth();
  const [currentView, setCurrentView] = useState<'public' | 'portal' | 'admin' | 'teacher'>('public');
  const [loginModalOpen, setLoginModalOpen] = useState(false);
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

  const fetchPublicData = async () => {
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

      setSettings(sets);
      setClasses(Array.isArray(cls) ? cls : []);
      setSubjects(Array.isArray(subs) ? subs : []);
      setTeachers(Array.isArray(tchs) ? tchs : []);
      setAnnouncements(Array.isArray(anns) ? anns : []);
      setEvents(Array.isArray(evs) ? evs : []);
      setGallery(Array.isArray(gals) ? gals : []);
    } catch (err) {
      console.error('Failed to load school public data:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPublicData();
  }, []);

  const handleApplyForClass = (className: string) => {
    setPreselectedClass(className);
    setCurrentView('public');
    setTimeout(() => {
      const el = document.getElementById('admissions');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }, 100);
  };

  const handleOpenAdmission = () => {
    setCurrentView('public');
    setTimeout(() => {
      const el = document.getElementById('admissions');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }, 100);
  };

  const handleNavigateSection = (sectionId: string) => {
    setCurrentView('public');
    setTimeout(() => {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }, 100);
  };

  if (loading || !settings) {
    return (
      <div className="min-h-screen bg-neutral-900 flex items-center justify-center p-4">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto" />
          <h1 className="text-white text-base font-bold font-display tracking-tight">
            Shawan School & College
          </h1>
          <p className="text-neutral-400 text-xs">Paharpur, Dera Ismail Khan, Pakistan</p>
        </div>
      </div>
    );
  }

  // Render Portal View
  if (currentView === 'portal') {
    return <StudentPortal onBackToWebsite={() => setCurrentView('public')} />;
  }

  // Render Admin View
  if (currentView === 'admin') {
    return (
      <AdminDashboard
        onBackToWebsite={() => setCurrentView('public')}
        onRefreshSiteSettings={fetchPublicData}
      />
    );
  }

  // Render Teacher View
  if (currentView === 'teacher') {
    return <TeacherPortal onBackToWebsite={() => setCurrentView('public')} />;
  }

  // Render Public Website
  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-neutral-50 flex flex-col text-neutral-900 selection:bg-emerald-900 selection:text-white">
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
      <main className="w-full max-w-full overflow-x-hidden flex-1">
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

      {/* Authentication Modal */}
      <LoginModal
        isOpen={loginModalOpen}
        onClose={() => setLoginModalOpen(false)}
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
