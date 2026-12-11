import React from 'react';
import { CreditCard, Award, HelpCircle } from 'lucide-react';
import { ClassItem } from '../types';

interface FeesSectionProps {
  classes: ClassItem[];
  onOpenAdmission: () => void;
}

export const FeesSection: React.FC<FeesSectionProps> = ({ classes, onOpenAdmission }) => {
  return (
    <section id="fees" className="py-20 bg-neutral-50 border-b border-neutral-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mb-12">
          <div className="text-xs font-semibold text-emerald-800 tracking-wider uppercase mb-2">
            Tuition & Scholarship Policies
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold text-neutral-950 font-display tracking-tight text-balance mb-4">
            Transparent and Affordable Academic Structure
          </h2>
          <p className="text-sm text-neutral-600 leading-relaxed text-pretty">
            We maintain structured, transparent tuition fees with substantial merit concessions for high-achieving students
            and orphan support allowances.
          </p>
        </div>

        {/* Fee Table */}
        <div className="bg-white rounded-2xl border border-neutral-200 overflow-hidden shadow-sm mb-10">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-neutral-100/80 text-neutral-700 font-semibold border-b border-neutral-200">
                <tr>
                  <th className="py-3.5 px-6">Class / Program</th>
                  <th className="py-3.5 px-6">Curriculum Level</th>
                  <th className="py-3.5 px-6">Stream / Group</th>
                  <th className="py-3.5 px-6 text-right">Monthly Tuition Fee</th>
                  <th className="py-3.5 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-150">
                {classes.map(cls => (
                  <tr key={cls.id} className="hover:bg-neutral-50/80 transition-colors">
                    <td className="py-3.5 px-6 font-semibold text-neutral-900">
                      {cls.name}
                    </td>
                    <td className="py-3.5 px-6 text-neutral-600">
                      {cls.grade_level}
                    </td>
                    <td className="py-3.5 px-6 text-neutral-600">
                      {cls.stream}
                    </td>
                    <td className="py-3.5 px-6 text-right font-mono font-bold text-neutral-900 tabular-nums">
                      PKR {cls.monthly_tuition_fee.toLocaleString()}
                    </td>
                    <td className="py-3.5 px-6 text-right">
                      <button
                        onClick={onOpenAdmission}
                        className="text-xs font-semibold text-emerald-800 hover:text-emerald-950 hover:underline cursor-pointer"
                      >
                        Enroll
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Scholarships & Payment Modes */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="p-6 bg-white rounded-2xl border border-neutral-200 shadow-sm">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-900 flex items-center justify-center mb-3">
              <Award className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-bold text-neutral-900 mb-1">Merit Scholarships</h3>
            <p className="text-xs text-neutral-600 leading-relaxed">
              Up to 50% tuition waiver for students securing 85%+ in BISE Matric exams or distinction positions in annual evaluations.
            </p>
          </div>

          <div className="p-6 bg-white rounded-2xl border border-neutral-200 shadow-sm">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-900 flex items-center justify-center mb-3">
              <CreditCard className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-bold text-neutral-900 mb-1">Payment Methods</h3>
            <p className="text-xs text-neutral-600 leading-relaxed">
              Fees are payable by the 10th of every month via bank challan (Allied Bank / HBL Paharpur Branch) or direct school cash counter.
            </p>
          </div>

          <div className="p-6 bg-white rounded-2xl border border-neutral-200 shadow-sm">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-900 flex items-center justify-center mb-3">
              <HelpCircle className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-bold text-neutral-900 mb-1">Financial Concessions</h3>
            <p className="text-xs text-neutral-600 leading-relaxed">
              Kinship discount (20% for 2nd sibling) and special welfare concessions for deserving families upon committee verification.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
};
