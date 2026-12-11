import React from 'react';
import { ArrowRight, MapPin, CheckCircle2, BookOpen, ShieldCheck } from 'lucide-react';
import { SchoolSettings } from '../types';

interface HeroSectionProps {
  settings: SchoolSettings;
  onApplyClick: () => void;
  onExploreClick: () => void;
}

export const HeroSection: React.FC<HeroSectionProps> = ({
  settings,
  onApplyClick,
  onExploreClick,
}) => {
  return (
    <section className="relative overflow-hidden bg-neutral-900 text-white min-h-[620px] flex items-center">
      {/* Background Campus Image with measured contrast scrim */}
      <div className="absolute inset-0 z-0">
        <img
          src="/src/assets/images/hero_school_campus_1790606578302.jpg"
          alt="Shawan School and College Campus in Paharpur"
          className="w-full h-full object-cover object-center"
          referrerPolicy="no-referrer"
        />
        <div className="absolute inset-0 bg-gradient-to-r from-neutral-950/95 via-neutral-950/80 to-neutral-950/40" />
        <div className="absolute inset-0 bg-radial from-transparent via-neutral-950/40 to-neutral-950/90" />
      </div>

      <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20 lg:py-28">
        <div className="max-w-3xl">
          {/* Unboxed Metadata Trust Line (Zero-pill discipline) */}
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-emerald-400 mb-4 tracking-wide">
            <span className="flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-emerald-400" />
              <span>Paharpur, Dera Ismail Khan, Pakistan</span>
            </span>
            <span aria-hidden="true" className="text-neutral-500">·</span>
            <span>BISE D.I. Khan Registered</span>
            <span aria-hidden="true" className="text-neutral-500">·</span>
            <span>Pre-School to Intermediate (HSSC)</span>
          </div>

          {/* Primary Brand & Headline */}
          <h1 className="text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white font-display mb-5 text-balance leading-[1.15]">
            {settings.school_name || 'Shawan School and College'}
          </h1>

          <p className="text-base sm:text-lg text-neutral-300 font-normal leading-relaxed mb-8 max-w-2xl text-pretty">
            {settings.hero_subtitle ||
              'A premier educational institution on Rangpur Road in Paharpur, D.I. Khan offering comprehensive schooling and collegiate programs with modern science facilities, experienced faculty, and rigorous academic discipline.'}
          </p>

          {/* CTAs */}
          <div className="flex flex-wrap items-center gap-4 mb-12">
            <button
              onClick={onApplyClick}
              className="px-6 py-3.5 text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-600 rounded-lg shadow-lg hover:shadow-emerald-900/30 transition-all flex items-center gap-2 cursor-pointer"
            >
              <span>Apply for Admission</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              onClick={onExploreClick}
              className="px-6 py-3.5 text-sm font-semibold text-neutral-200 bg-white/10 hover:bg-white/15 backdrop-blur-sm border border-white/20 rounded-lg transition-all cursor-pointer"
            >
              Explore Our School
            </button>
          </div>

          {/* Verified Trust Markers */}
          <div className="pt-8 border-t border-white/15 grid grid-cols-2 sm:grid-cols-3 gap-6">
            <div>
              <div className="flex items-center gap-1.5 text-emerald-400 text-xs font-semibold uppercase tracking-wider mb-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Accreditation</span>
              </div>
              <p className="text-xs text-neutral-300">
                BISE D.I. Khan & KP PSRA
              </p>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-emerald-400 text-xs font-semibold uppercase tracking-wider mb-1">
                <BookOpen className="w-3.5 h-3.5" />
                <span>Programs</span>
              </div>
              <p className="text-xs text-neutral-300">
                Matric Science, F.Sc & ICS
              </p>
            </div>

            <div className="col-span-2 sm:col-span-1">
              <div className="flex items-center gap-1.5 text-emerald-400 text-xs font-semibold uppercase tracking-wider mb-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Location</span>
              </div>
              <p className="text-xs text-neutral-300 font-mono">
                4X48+MRH, Rangpur Road
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
