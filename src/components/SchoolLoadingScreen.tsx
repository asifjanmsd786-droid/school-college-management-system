import React from 'react';

interface SchoolLoadingScreenProps {
  message?: string;
}

export const SchoolLoadingScreen: React.FC<SchoolLoadingScreenProps> = ({
  message = 'Preparing your workspace',
}) => (
  <div className="ssc-loading-screen" role="status" aria-live="polite" aria-busy="true">
    <div className="ssc-loading-content">
      <div className="ssc-loading-mark" aria-hidden="true">
        <span className="ssc-loading-ring" />
        <span className="ssc-loading-ring ssc-loading-ring-secondary" />
        <span className="ssc-loading-book">
          <i className="ssc-loading-page ssc-loading-page-left" />
          <i className="ssc-loading-page ssc-loading-page-right" />
          <i className="ssc-loading-spine" />
        </span>
        <i className="ssc-loading-spark ssc-loading-spark-one" />
        <i className="ssc-loading-spark ssc-loading-spark-two" />
        <i className="ssc-loading-spark ssc-loading-spark-three" />
      </div>
      <h1 className="ssc-loading-title">School &amp; College Management</h1>
      <p className="ssc-loading-message">{message}</p>
      <div className="ssc-loading-dots" aria-hidden="true">
        <i /><i /><i />
      </div>
      <div className="ssc-loading-progress" aria-hidden="true">
        <span />
      </div>
      <p className="ssc-loading-tag">LEARN · MANAGE · GROW</p>
    </div>
    <span className="sr-only">Loading, please wait.</span>
  </div>
);
