import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { InventoryItemModel, InventoryMovementModel, AuditLogModel } from './models/index.ts';

export const inventoryRouter = express.Router();
inventoryRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

const clean = (value: unknown, max = 160) => String(value ?? '').trim().slice(0, max);
const makeId = (prefix: string) => prefix + '_' + crypto.randomUUID();
const dbReady = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Inventory service is unavailable because the database is offline. No changes were saved.' });
  return false;
};
async function audit(req: AuthenticatedRequest, action: string, targetId: string, details: string) {
  await AuditLogModel.create({
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin', action, target_type: 'Inventory',
    target_id: targetId, details, timestamp: new Date().toISOString(),
  });
}

inventoryRouter.get('/items', async (_req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const items = await InventoryItemModel.find({ active: true }).sort({ category: 1, name: 1 }).limit(3000).lean();
    return res.json(items.map(item => ({ ...item, id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level })));
  } catch { return res.status(500).json({ error: 'Unable to load inventory items.' }); }
});

inventoryRouter.post('/items', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const name = clean(req.body?.name, 160), category = clean(req.body?.category, 80), unit = clean(req.body?.unit, 30);
  const quantity = Number(req.body?.quantity_on_hand ?? 0), reorder = Number(req.body?.reorder_level ?? 0);
  if (!name || !category || !unit || !Number.isSafeInteger(quantity) || quantity < 0 || !Number.isSafeInteger(reorder) || reorder < 0) {
    return res.status(400).json({ error: 'Name, category, unit and valid non-negative whole-number quantities are required.' });
  }
  try {
    const item = await InventoryItemModel.create({
      item_id: makeId('item'), name, category, unit, quantity_on_hand: quantity, reorder_level: reorder,
      description: clean(req.body?.description, 1000), location: clean(req.body?.location, 120), active: true,
    });
    await audit(req, 'Created inventory item', item.item_id, name + ' · opening stock ' + quantity + ' ' + unit);
    if (quantity > 0) await InventoryMovementModel.create({
      movement_id: makeId('move'), item_id: item.item_id, item_name: item.name, movement_type: 'Stock In',
      quantity, balance_after: quantity, reason: 'Opening stock', reference: '',
      performed_by: req.user!.id, performed_by_name: req.user!.name || 'Administrator',
    });
    return res.status(201).json({ ...item.toObject(), id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level });
  } catch { return res.status(500).json({ error: 'Unable to create inventory item.' }); }
});

inventoryRouter.patch('/items/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 100);
  const update: Record<string, unknown> = {};
  for (const key of ['name', 'category', 'unit', 'description', 'location']) if (req.body?.[key] !== undefined) update[key] = clean(req.body[key], key === 'description' ? 1000 : 160);
  if (req.body?.reorder_level !== undefined) {
    const value = Number(req.body.reorder_level);
    if (!Number.isSafeInteger(value) || value < 0) return res.status(400).json({ error: 'Reorder level must be a non-negative whole number.' });
    update.reorder_level = value;
  }
  if (Object.keys(update).length === 0) return res.status(400).json({ error: 'No valid fields supplied.' });
  try {
    const item = await InventoryItemModel.findOneAndUpdate({ item_id: id, active: true }, { $set: update }, { new: true, runValidators: true });
    if (!item) return res.status(404).json({ error: 'Inventory item not found.' });
    await audit(req, 'Updated inventory item', item.item_id, Object.keys(update).join(', '));
    return res.json({ ...item.toObject(), id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level });
  } catch { return res.status(500).json({ error: 'Unable to update inventory item.' }); }
});

inventoryRouter.post('/items/:id/movements', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 100), type = String(req.body?.movement_type || '');
  const quantity = Number(req.body?.quantity), reason = clean(req.body?.reason, 500);
  const reference = clean(req.body?.reference, 120);
  if (!id || !['Stock In', 'Stock Out'].includes(type) || !Number.isSafeInteger(quantity) || quantity < 1 || !reason) {
    return res.status(400).json({ error: 'Choose stock-in or stock-out, enter a positive whole-number quantity and a reason.' });
  }
  try {
    const filter: Record<string, unknown> = { item_id: id, active: true };
    const update = type === 'Stock In' ? { $inc: { quantity_on_hand: quantity } } : { $inc: { quantity_on_hand: -quantity } };
    if (type === 'Stock Out') filter.quantity_on_hand = { $gte: quantity };
    const item = await InventoryItemModel.findOneAndUpdate(filter, update, { new: true, runValidators: true });
    if (!item) {
      const exists = await InventoryItemModel.exists({ item_id: id, active: true });
      return exists ? res.status(409).json({ error: 'Insufficient stock. Stock-out cannot make inventory negative.' }) : res.status(404).json({ error: 'Inventory item not found.' });
    }
    const movement = await InventoryMovementModel.create({
      movement_id: makeId('move'), item_id: item.item_id, item_name: item.name, movement_type: type,
      quantity, balance_after: item.quantity_on_hand, reason, reference,
      performed_by: req.user!.id, performed_by_name: req.user!.name || 'Administrator',
    });
    await audit(req, type, item.item_id, quantity + ' ' + item.unit + ' · ' + reason);
    return res.status(201).json({ movement, item: { ...item.toObject(), id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level } });
  } catch { return res.status(500).json({ error: 'Unable to record stock movement.' }); }
});

inventoryRouter.get('/movements', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const filter: Record<string, unknown> = {};
    if (req.query.item_id) filter.item_id = clean(req.query.item_id, 100);
    const movements = await InventoryMovementModel.find(filter).sort({ created_at: -1 }).limit(500).lean();
    return res.json(movements);
  } catch { return res.status(500).json({ error: 'Unable to load stock movement history.' }); }
});

inventoryRouter.delete('/items/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 100);
  try {
    const item = await InventoryItemModel.findOneAndUpdate({ item_id: id, active: true }, { $set: { active: false } }, { new: true });
    if (!item) return res.status(404).json({ error: 'Inventory item not found.' });
    await audit(req, 'Archived inventory item', id, item.name);
    return res.json({ success: true });
  } catch { return res.status(500).json({ error: 'Unable to archive inventory item.' }); }
});
