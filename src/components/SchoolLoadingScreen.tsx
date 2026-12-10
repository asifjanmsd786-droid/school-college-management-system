import React from 'react';
import { BookOpen } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';

interface SchoolLoadingScreenProps {
  message?: string;
}

export const SchoolLoadingScreen: React.FC<SchoolLoadingScreenProps> = ({
  message = 'Preparing your workspace',
}) => {
  const shouldReduceMotion = useReducedMotion();

  return (
    <main className="ssc-loading-screen" role="status" aria-live="polite" aria-busy="true">
      <section className="ssc-loading-content" aria-label="School system loading">
        <div className="ssc-loading-mark" aria-hidden="true">
          <motion.div
            className="ssc-loading-orbit"
            animate={shouldReduceMotion ? { rotate: 0 } : { rotate: 360 }}
            transition={shouldReduceMotion ? { duration: 0 } : { duration: 3.2, ease: 'linear', repeat: Infinity }}
          />
          <motion.div
            className="ssc-loading-core"
            animate={shouldReduceMotion ? { scale: 1 } : { scale: [1, 1.045, 1], rotate: [0, -2, 0] }}
            transition={shouldReduceMotion ? { duration: 0 } : { duration: 2.4, ease: 'easeInOut', repeat: Infinity }}
          >
            <BookOpen size={34} strokeWidth={1.7} />
          </motion.div>
        </div>

        <div className="ssc-loading-copy">
          <p className="ssc-loading-eyebrow">SCHOOL &amp; COLLEGE MANAGEMENT SYSTEM</p>
          <h1 className="ssc-loading-title">Preparing your workspace</h1>
          <p className="ssc-loading-message">{message}</p>
        </div>

        <div className="ssc-loading-progress" aria-hidden="true">
          <motion.span
            animate={shouldReduceMotion ? { scaleX: 0.45 } : { scaleX: [0.08, 0.92, 0.08] }}
            transition={shouldReduceMotion ? { duration: 0 } : { duration: 2.5, ease: 'easeInOut', repeat: Infinity }}
          />
        </div>
        <p className="ssc-loading-tag">LEARN <span>·</span> MANAGE <span>·</span> GROW</p>
      </section>
      <span className="sr-only">Loading, please wait.</span>
    </main>
  );
};
