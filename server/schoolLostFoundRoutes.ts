import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel, SchoolLostFoundModel } from './models/index.ts';

export const schoolLostFoundRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const statuses = ['Found', 'Claimed', 'Disposed'] as const;
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Lost and found service is temporarily unavailable.' });
  return false;
};
const dto = (row: any) => ({
  item_id: String(row.item_id), item_name: String(row.item_name), description: String(row.description || ''),
  category: String(row.category || 'Other'), location_found: String(row.location_found), date_found: String(row.date_found),
  status: row.status, claimed_by: String(row.claimed_by || ''), claim_contact: String(row.claim_contact || ''),
  notes: String(row.notes || ''), recorded_by_name: String(row.recorded_by_name || ''),
  created_at: row.created_at ? new Date(row.created_at).toISOString() : undefined,
});
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({ user_id: req.user!.id, user_name: req.user!.name || 'School Admin', user_role: req.user!.role, action, target_type: 'SchoolLostFound', target_id: id, details, timestamp: new Date().toISOString() });
}
schoolLostFoundRouter.get('/admin/lost-and-found', authenticateToken, requireExactRole(['admin', 'super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try { const rows = await SchoolLostFoundModel.find({}).sort({ date_found: -1, created_at: -1 }).limit(500).lean(); return res.json({ items: rows.map(dto) }); }
  catch { return res.status(500).json({ error: 'Unable to load lost and found records.' }); }
});
schoolLostFoundRouter.post('/admin/lost-and-found', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const itemName = clean(req.body?.item_name, 120), location = clean(req.body?.location_found, 120), date = clean(req.body?.date_found, 10);
  if (!itemName || !location || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) return res.status(400).json({ error: 'A valid item name, location and found date are required.' });
  try {
    const id = 'lostfound_' + crypto.randomUUID();
    const row = await SchoolLostFoundModel.create({ item_id: id, item_name: itemName, description: clean(req.body?.description,1000), category: clean(req.body?.category,50) || 'Other', location_found: location, date_found: date, notes: clean(req.body?.notes,1000), recorded_by_user_id: req.user!.id, recorded_by_name: req.user!.name || 'School Admin' });
    await audit(req, 'Recorded found item', id, itemName + ' · ' + location);
    return res.status(201).json({ success: true, item: dto(row) });
  } catch { return res.status(500).json({ error: 'Unable to save lost and found record.' }); }
});
schoolLostFoundRouter.patch('/admin/lost-and-found/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const status = req.body?.status;
  if (!statuses.includes(status)) return res.status(400).json({ error: 'Invalid item status.' });
  const claimedBy = clean(req.body?.claimed_by,120), contact = clean(req.body?.claim_contact,80);
  if (status === 'Claimed' && !claimedBy) return res.status(400).json({ error: 'Claimant name is required when marking an item claimed.' });
  try {
    const row = await SchoolLostFoundModel.findOneAndUpdate({ item_id: clean(req.params.id,120) }, { $set: { status, claimed_by: status === 'Claimed' ? claimedBy : '', claim_contact: status === 'Claimed' ? contact : '' } }, { new: true, runValidators: true });
    if (!row) return res.status(404).json({ error: 'Lost and found item not found.' });
    await audit(req, 'Updated lost and found status', row.item_id, row.item_name + ' · ' + status);
    return res.json({ success: true, item: dto(row) });
  } catch { return res.status(500).json({ error: 'Unable to update item status.' }); }
});
schoolLostFoundRouter.delete('/admin/lost-and-found/:id', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const id = clean(req.params.id,120), row = await SchoolLostFoundModel.findOneAndDelete({ item_id: id });
    if (!row) return res.status(404).json({ error: 'Lost and found item not found.' });
    await audit(req, 'Deleted lost and found item', id, row.item_name);
    return res.json({ success: true });
  } catch { return res.status(500).json({ error: 'Unable to delete lost and found item.' }); }
});
