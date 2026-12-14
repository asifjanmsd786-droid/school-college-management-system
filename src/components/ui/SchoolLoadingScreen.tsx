import React from 'react';
import { BookOpen, GraduationCap } from 'lucide-react';

interface SchoolLoadingScreenProps {
  title?: string;
  detail?: string;
}

export const SchoolLoadingScreen: React.FC<SchoolLoadingScreenProps> = ({
  title = 'Preparing your school workspace',
  detail = 'Securely loading your academic information',
}) => (
  <div className="ssc-loading-screen" role="status" aria-live="polite" aria-busy="true">
    <div className="ssc-loading-orbit" aria-hidden="true">
      <span className="ssc-loading-orbit-ring ssc-loading-orbit-ring-one" />
      <span className="ssc-loading-orbit-ring ssc-loading-orbit-ring-two" />
      <span className="ssc-loading-emblem">
        <BookOpen className="h-8 w-8" strokeWidth={1.7} />
      </span>
      <span className="ssc-loading-cap">
        <GraduationCap className="h-5 w-5" strokeWidth={2} />
      </span>
    </div>
    <div className="ssc-loading-copy">
      <p className="ssc-loading-brand">SHAWAN SCHOOL &amp; COLLEGE</p>
      <h1>{title}</h1>
      <p>{detail}</p>
    </div>
    <div className="ssc-loading-skeleton" aria-hidden="true">
      <span /><span /><span />
    </div>
    <span className="sr-only">Please wait.</span>
  </div>
);
