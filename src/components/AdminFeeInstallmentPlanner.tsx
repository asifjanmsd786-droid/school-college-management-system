import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Printer, WalletCards, AlertCircle } from 'lucide-react';
import type { FeeRecord } from '../types';

interface AdminFeeInstallmentPlannerProps {
  fees: FeeRecord[];
}

const money = (amount: number) =>
  new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', maximumFractionDigits: 0 }).format(amount);

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

export const AdminFeeInstallmentPlanner: React.FC<AdminFeeInstallmentPlannerProps> = ({ fees }) => {
  const eligibleFees = useMemo(
    () => fees.filter(fee => Number(fee.pending_amount) > 0),
    [fees]
  );
  const [feeId, setFeeId] = useState('');
  const [count, setCount] = useState(3);
  const [frequency, setFrequency] = useState<'weekly' | 'biweekly' | 'monthly'>('monthly');
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));

  useEffect(() => {
    if (!eligibleFees.some(fee => fee.id === feeId)) {
      setFeeId(eligibleFees[0]?.id || '');
    }
  }, [eligibleFees, feeId]);

  const selectedFee = eligibleFees.find(fee => fee.id === feeId);
  const schedule = useMemo(() => {
    if (!selectedFee || !Number.isFinite(Number(selectedFee.pending_amount))) return [];
    const total = Math.max(0, Math.round(Number(selectedFee.pending_amount)));
    const base = Math.floor(total / count);
    const remainder = total - base * count;
    const interval = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : 30;
    const start = new Date(`${startDate}T12:00:00`);
    if (Number.isNaN(start.getTime())) return [];
    return Array.from({ length: count }, (_, index) => ({
      number: index + 1,
      dueDate: addDays(start, interval * index).toISOString().slice(0, 10),
      amount: base + (index < remainder ? 1 : 0),
    }));
  }, [selectedFee, count, frequency, startDate]);

  const totalScheduled = schedule.reduce((sum, item) => sum + item.amount, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-neutral-900">Fee Installment Planner</h2>
          <p className="text-xs text-neutral-500 mt-1">Prepare a proposed payment schedule from an existing outstanding fee voucher.</p>
        </div>
        <button type="button" onClick={() => window.print()} disabled={!selectedFee || schedule.length === 0}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white px-4 py-2.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50">
          <Printer className="w-4 h-4" /> Print schedule
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="lg:col-span-2 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-neutral-900"><CalendarClock className="w-4 h-4 text-emerald-700" /> Schedule settings</div>
          <div className="space-y-1.5">
            <label htmlFor="installment-fee" className="block text-xs font-semibold text-neutral-700">Outstanding fee voucher</label>
            <select id="installment-fee" value={feeId} onChange={event => setFeeId(event.target.value)}
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm">
              {eligibleFees.length === 0 && <option value="">No outstanding vouchers available</option>}
              {eligibleFees.map(fee => <option key={fee.id} value={fee.id}>{fee.student_name} · {fee.class_name} · {fee.fee_month} {fee.year} · {money(fee.pending_amount)}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="installment-count" className="block text-xs font-semibold text-neutral-700">Number of installments</label>
              <select id="installment-count" value={count} onChange={event => setCount(Number(event.target.value))}
                className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm">
                {[2, 3, 4, 5, 6, 8, 10, 12].map(value => <option key={value} value={value}>{value} installments</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="installment-frequency" className="block text-xs font-semibold text-neutral-700">Frequency</label>
              <select id="installment-frequency" value={frequency} onChange={event => setFrequency(event.target.value as typeof frequency)}
                className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm">
                <option value="weekly">Weekly</option><option value="biweekly">Every 2 weeks</option><option value="monthly">Monthly (30 days)</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="installment-start" className="block text-xs font-semibold text-neutral-700">First due date</label>
              <input id="installment-start" type="date" value={startDate} onChange={event => setStartDate(event.target.value)}
                className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm" />
            </div>
          </div>
          {selectedFee && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Student</p><p className="text-sm font-semibold text-neutral-900 mt-1">{selectedFee.student_name}</p></div>
              <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Voucher total</p><p className="text-sm font-semibold text-neutral-900 mt-1">{money(selectedFee.total_amount)}</p></div>
              <div className="rounded-xl bg-amber-50 border border-amber-200 p-3"><p className="text-[11px] text-amber-800">Outstanding balance</p><p className="text-sm font-bold text-amber-950 mt-1">{money(selectedFee.pending_amount)}</p></div>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-neutral-900"><WalletCards className="w-4 h-4 text-emerald-700" /> Plan summary</div>
          <p className="text-[11px] text-neutral-500 mt-4">Amount per installment</p>
          <p className="text-2xl font-bold text-neutral-950 mt-1">{schedule.length ? money(schedule[0].amount) : '—'}</p>
          <div className="border-t border-neutral-100 mt-4 pt-3 space-y-2 text-xs">
            <div className="flex justify-between"><span className="text-neutral-500">Installments</span><strong>{schedule.length}</strong></div>
            <div className="flex justify-between"><span className="text-neutral-500">Scheduled total</span><strong>{money(totalScheduled)}</strong></div>
            <div className="flex justify-between"><span className="text-neutral-500">Remaining after plan</span><strong>{money(Math.max(0, Number(selectedFee?.pending_amount || 0) - totalScheduled))}</strong></div>
          </div>
        </section>
      </div>

      <section className="rounded-2xl border border-neutral-200 bg-white overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-neutral-100">
          <h3 className="text-sm font-bold text-neutral-900">Proposed installment schedule</h3>
          <p className="text-[11px] text-neutral-500 mt-1">Amounts are balanced automatically so the installments add up to the outstanding balance.</p>
        </div>
        {schedule.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-neutral-50 text-neutral-600"><tr><th className="px-4 py-3">#</th><th className="px-4 py-3">Due date</th><th className="px-4 py-3 text-right">Installment amount</th><th className="px-4 py-3 text-right">Balance after payment</th></tr></thead>
              <tbody className="divide-y divide-neutral-100">
                {schedule.map((item, index) => <tr key={item.number}><td className="px-4 py-3 font-semibold">{item.number}</td><td className="px-4 py-3">{item.dueDate}</td><td className="px-4 py-3 text-right font-semibold">{money(item.amount)}</td><td className="px-4 py-3 text-right text-neutral-600">{money(schedule.slice(index + 1).reduce((sum, next) => sum + next.amount, 0))}</td></tr>)}
              </tbody>
              <tfoot className="bg-neutral-50 font-bold"><tr><td colSpan={2} className="px-4 py-3">Total</td><td className="px-4 py-3 text-right">{money(totalScheduled)}</td><td className="px-4 py-3 text-right">{money(0)}</td></tr></tfoot>
            </table>
          </div>
        ) : (
          <div className="p-8 text-center"><AlertCircle className="w-7 h-7 text-neutral-400 mx-auto mb-2" /><p className="text-sm font-semibold text-neutral-700">No outstanding fee vouchers</p><p className="text-xs text-neutral-500 mt-1">Create or load a fee voucher before planning installments.</p></div>
        )}
      </section>
      <p className="text-[11px] text-neutral-500">Planning only: this preview does not change fee records, record payments, notify parents, or save an installment agreement. Confirm the schedule with the family and record each payment through the existing fee workflow.</p>
    </div>
  );
};
