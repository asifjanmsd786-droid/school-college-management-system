import React, { useState } from 'react';
import { Menu, X, User as UserIcon, Shield, LogOut, GraduationCap } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface NavbarProps {
  onOpenLogin: () => void;
  onOpenPortal: () => void;
  onOpenAdmission: () => void;
  currentView: 'public' | 'portal' | 'admin' | 'teacher';
  setCurrentView: (view: 'public' | 'portal' | 'admin' | 'teacher') => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  onOpenLogin,
  onOpenPortal,
  onOpenAdmission,
  currentView,
  setCurrentView,
}) => {
  const { user, logout } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleNavClick = (anchorId: string) => {
    if (currentView !== 'public') {
      setCurrentView('public');
      setTimeout(() => {
        const el = document.getElementById(anchorId);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } else {
      const el = document.getElementById(anchorId);
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    }
    setMobileMenuOpen(false);
  };

  return (
    <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-neutral-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-18 flex items-center justify-between">
        {/* Zone 1: Single text element wordmark */}
        <button
          onClick={() => {
            setCurrentView('public');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
          className="text-left group cursor-pointer"
        >
          <span className="text-xl sm:text-2xl font-bold tracking-tight text-emerald-950 font-display transition-colors group-hover:text-emerald-800">
            Shawan School & College
          </span>
        </button>

        {/* Zone 2: 4-6 clean text navigation links */}
        <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-neutral-600">
          <button
            onClick={() => handleNavClick('about')}
            className="hover:text-emerald-900 transition-colors cursor-pointer py-1"
          >
            About
          </button>
          <button
            onClick={() => handleNavClick('academics')}
            className="hover:text-emerald-900 transition-colors cursor-pointer py-1"
          >
            Academics
          </button>
          <button
            onClick={() => handleNavClick('admissions')}
            className="hover:text-emerald-900 transition-colors cursor-pointer py-1"
          >
            Admissions
          </button>
          <button
            onClick={() => handleNavClick('facilities')}
            className="hover:text-emerald-900 transition-colors cursor-pointer py-1"
          >
            Facilities
          </button>
          <button
            onClick={() => handleNavClick('news-events')}
            className="hover:text-emerald-900 transition-colors cursor-pointer py-1"
          >
            News & Events
          </button>
          <button
            onClick={() => handleNavClick('contact')}
            className="hover:text-emerald-900 transition-colors cursor-pointer py-1"
          >
            Contact
          </button>
        </nav>

        {/* Zone 3: 1-2 primary actions */}
        <div className="hidden sm:flex items-center gap-3">
          {user ? (
            <div className="flex items-center gap-2">
              {['super_admin', 'admin'].includes(user.role) ? (
                <button
                  onClick={() => setCurrentView('admin')}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 ${
                    currentView === 'admin'
                      ? 'bg-emerald-900 text-white shadow-sm'
                      : 'bg-emerald-50 text-emerald-950 hover:bg-emerald-100 border border-emerald-200'
                  }`}
                >
                  <Shield className="w-3.5 h-3.5" />
                  <span>Admin Dashboard</span>
                </button>
              ) : user.role === 'teacher' ? (
                <button
                  onClick={() => setCurrentView('teacher')}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 ${
                    currentView === 'teacher'
                      ? 'bg-emerald-900 text-white shadow-sm'
                      : 'bg-emerald-50 text-emerald-950 hover:bg-emerald-100 border border-emerald-200'
                  }`}
                >
                  <GraduationCap className="w-3.5 h-3.5" />
                  <span>Teacher Portal</span>
                </button>
              ) : (
                <button
                  onClick={() => setCurrentView('portal')}
                  className={`px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center gap-1.5 ${
                    currentView === 'portal'
                      ? 'bg-emerald-900 text-white shadow-sm'
                      : 'bg-emerald-50 text-emerald-950 hover:bg-emerald-100 border border-emerald-200'
                  }`}
                >
                  <GraduationCap className="w-3.5 h-3.5" />
                  <span>{user.role === 'parent' ? 'Parent Portal' : 'Student Portal'}</span>
                </button>
              )}

              <button
                onClick={logout}
                title="Sign Out"
                className="p-2 text-neutral-500 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <button
                onClick={onOpenLogin}
                className="px-3.5 py-2 text-xs font-semibold text-neutral-700 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <UserIcon className="w-3.5 h-3.5" />
                <span>Portal Login / Register</span>
              </button>
              <button
                onClick={onOpenAdmission}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-900 hover:bg-emerald-800 rounded-lg transition-colors shadow-sm cursor-pointer whitespace-nowrap"
              >
                Apply for Admission
              </button>
            </div>
          )}
        </div>

        {/* Mobile menu button */}
        <div className="flex lg:hidden items-center gap-2">
          {user && (
            <button
              onClick={() => setCurrentView(user.role === 'student' || user.role === 'parent' ? 'portal' : 'admin')}
              className="p-2 text-emerald-900 bg-emerald-50 rounded-lg text-xs font-medium"
            >
              {currentView === 'public' ? 'Open App' : 'Site'}
            </button>
          )}
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-2 text-neutral-600 hover:text-neutral-900 rounded-lg"
            aria-label="Toggle menu"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-neutral-200 bg-white px-4 pt-3 pb-5 space-y-2">
          <button
            onClick={() => handleNavClick('about')}
            className="block w-full text-left py-2 text-sm font-medium text-neutral-700 hover:text-emerald-900"
          >
            About School
          </button>
          <button
            onClick={() => handleNavClick('academics')}
            className="block w-full text-left py-2 text-sm font-medium text-neutral-700 hover:text-emerald-900"
          >
            Academics & Classes
          </button>
          <button
            onClick={() => handleNavClick('admissions')}
            className="block w-full text-left py-2 text-sm font-medium text-neutral-700 hover:text-emerald-900"
          >
            Admissions
          </button>
          <button
            onClick={() => handleNavClick('facilities')}
            className="block w-full text-left py-2 text-sm font-medium text-neutral-700 hover:text-emerald-900"
          >
            Facilities & Campus
          </button>
          <button
            onClick={() => handleNavClick('news-events')}
            className="block w-full text-left py-2 text-sm font-medium text-neutral-700 hover:text-emerald-900"
          >
            News & Events
          </button>
          <button
            onClick={() => handleNavClick('contact')}
            className="block w-full text-left py-2 text-sm font-medium text-neutral-700 hover:text-emerald-900"
          >
            Location & Contact
          </button>

          <div className="pt-3 border-t border-neutral-200 flex flex-col gap-2">
            {user ? (
              <>
                <button
                  onClick={() => {
                    if (['super_admin', 'admin'].includes(user.role)) {
                      setCurrentView('admin');
                    } else if (user.role === 'teacher') {
                      setCurrentView('teacher');
                    } else {
                      setCurrentView('portal');
                    }
                    setMobileMenuOpen(false);
                  }}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-center text-white bg-emerald-900 rounded-lg"
                >
                  {['super_admin', 'admin'].includes(user.role)
                    ? 'Go to Admin Dashboard'
                    : user.role === 'teacher'
                    ? 'Go to Teacher Portal'
                    : 'Go to Student Portal'}
                </button>
                <button
                  onClick={() => {
                    logout();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full py-2 px-4 text-xs font-medium text-center text-neutral-600 border border-neutral-300 rounded-lg"
                >
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    onOpenLogin();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-center text-neutral-800 bg-neutral-100 rounded-lg"
                >
                  Portal Login
                </button>
                <button
                  onClick={() => {
                    onOpenAdmission();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full py-2.5 px-4 text-xs font-semibold text-center text-white bg-emerald-900 rounded-lg"
                >
                  Apply for Admission
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
