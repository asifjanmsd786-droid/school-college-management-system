import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { SchoolVisitorModel, AuditLogModel } from './models/index.ts';

export const schoolVisitorRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().replace(/\0/g, '').slice(0, max);
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Visitor management is temporarily unavailable because the database is offline.' });
  return false;
};
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({
    user_id: req.user!.id, user_name: req.user!.name || 'School Admin', user_role: req.user!.role,
    action, target_type: 'SchoolVisitor', target_id: id, details, timestamp: new Date().toISOString(),
  });
}

schoolVisitorRouter.get('/admin/visitors', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const status = clean(req.query.status, 20);
    const filter = status === 'CheckedIn' || status === 'CheckedOut' ? { status } : {};
    const rows = await SchoolVisitorModel.find(filter).sort({ check_in_at: -1 }).limit(500).lean();
    return res.json({ visitors: rows });
  } catch { return res.status(500).json({ error: 'Unable to load visitor log.' }); }
});

schoolVisitorRouter.post('/admin/visitors', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const visitorName = clean(req.body?.visitor_name, 120);
  const phone = clean(req.body?.phone, 30);
  const purpose = clean(req.body?.purpose, 500);
  const personToVisit = clean(req.body?.person_to_visit, 120);
  if (visitorName.length < 2 || phone.length < 7 || purpose.length < 3 || personToVisit.length < 2) {
    return res.status(400).json({ error: 'Visitor name, valid contact number, visit purpose and person to visit are required.' });
  }
  try {
    const row = await SchoolVisitorModel.create({
      visitor_id: 'visitor_' + crypto.randomUUID(), visitor_name: visitorName, phone, purpose, person_to_visit: personToVisit,
      student_id: clean(req.body?.student_id, 100), student_name: clean(req.body?.student_name, 120),
      vehicle_number: clean(req.body?.vehicle_number, 30), remarks: clean(req.body?.remarks, 500),
      status: 'CheckedIn', check_in_at: new Date(), checked_in_by_user_id: req.user!.id,
      checked_in_by_name: req.user!.name || 'School Admin',
    });
    await audit(req, 'Checked in school visitor', row.visitor_id, visitorName + ' · ' + purpose);
    return res.status(201).json({ success: true, visitor: row });
  } catch { return res.status(500).json({ error: 'Unable to check in visitor.' }); }
});

schoolVisitorRouter.patch('/admin/visitors/:id/checkout', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  try {
    const row = await SchoolVisitorModel.findOne({ visitor_id: id });
    if (!row) return res.status(404).json({ error: 'Visitor record not found.' });
    if (row.status === 'CheckedOut') return res.status(409).json({ error: 'This visitor has already checked out.' });
    row.status = 'CheckedOut';
    row.check_out_at = new Date();
    row.checked_out_by_user_id = req.user!.id;
    row.checked_out_by_name = req.user!.name || 'School Admin';
    await row.save();
    await audit(req, 'Checked out school visitor', id, row.visitor_name);
    return res.json({ success: true, visitor: row });
  } catch { return res.status(500).json({ error: 'Unable to check out visitor.' }); }
});
