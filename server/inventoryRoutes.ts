import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { InventoryItemModel, InventoryMovementModel, AuditLogModel } from './models/index.ts';

export const inventoryRouter = express.Router();
inventoryRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
inventoryRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

const clean = (value: unknown, max = 160) => String(value ?? '').trim().slice(0, max);
const makeId = (prefix: string) => prefix + '_' + crypto.randomUUID();
const dbReady = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Inventory service is unavailable because the database is offline. No changes were saved.' });
  return false;
};

// Keep the stock balance, movement ledger and audit event in one MongoDB transaction.
// MongoDB must run as a replica set (Atlas clusters already support transactions).
async function audit(session: ClientSession, req: AuthenticatedRequest, action: string, targetId: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown', user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin', action, target_type: 'Inventory',
    target_id: targetId, details, timestamp: new Date().toISOString(),
  }], { session });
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
  const itemId = makeId('item');
  const movementId = makeId('move');
  const session = await mongoose.startSession();
  try {
    let item: any;
    await session.withTransaction(async () => {
      const created = await InventoryItemModel.create([{
        item_id: itemId, name, category, unit, quantity_on_hand: quantity, reorder_level: reorder,
        description: clean(req.body?.description, 1000), location: clean(req.body?.location, 120), active: true,
      }], { session });
      item = created[0];
      await audit(session, req, 'Created inventory item', item.item_id, name + ' · opening stock ' + quantity + ' ' + unit);
      if (quantity > 0) await InventoryMovementModel.create([{
        movement_id: movementId, item_id: item.item_id, item_name: item.name, movement_type: 'Stock In',
        quantity, balance_after: quantity, reason: 'Opening stock', reference: '',
        performed_by: req.user!.id, performed_by_name: req.user!.name || 'Administrator',
      }], { session });
    });
    return res.status(201).json({ ...item.toObject(), id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level });
  } catch { return res.status(500).json({ error: 'Unable to create inventory item. No changes were committed.' }); }
  finally { await session.endSession(); }
});

inventoryRouter.patch('/items/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 100);
  const update: Record<string, unknown> = {};
  for (const key of ['name', 'category', 'unit', 'description', 'location']) {
    if (req.body?.[key] === undefined) continue;
    const maxLength: Record<string, number> = { name: 160, category: 80, unit: 30, description: 1000, location: 120 };
    const value = clean(req.body[key], maxLength[key]);
    if (['name', 'category', 'unit'].includes(key) && !value) {
      return res.status(400).json({ error: 'Name, category and unit cannot be empty.' });
    }
    update[key] = value;
  }
  if (req.body?.reorder_level !== undefined) {
    const value = Number(req.body.reorder_level);
    if (!Number.isSafeInteger(value) || value < 0) return res.status(400).json({ error: 'Reorder level must be a non-negative whole number.' });
    update.reorder_level = value;
  }
  if (Object.keys(update).length === 0) return res.status(400).json({ error: 'No valid fields supplied.' });
  const session = await mongoose.startSession();
  try {
    let item: any = null;
    await session.withTransaction(async () => {
      item = await InventoryItemModel.findOneAndUpdate(
        { item_id: id, active: true }, { $set: update }, { new: true, runValidators: true, session },
      );
      if (item) await audit(session, req, 'Updated inventory item', item.item_id, Object.keys(update).join(', '));
    });
    if (!item) return res.status(404).json({ error: 'Inventory item not found.' });
    return res.json({ ...item.toObject(), id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level });
  } catch { return res.status(500).json({ error: 'Unable to update inventory item. No changes were committed.' }); }
  finally { await session.endSession(); }
});

inventoryRouter.post('/items/:id/movements', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 100), type = String(req.body?.movement_type || '');
  const quantity = Number(req.body?.quantity), reason = clean(req.body?.reason, 500);
  const reference = clean(req.body?.reference, 120);
  if (!id || !['Stock In', 'Stock Out'].includes(type) || !Number.isSafeInteger(quantity) || quantity < 1 || !reason) {
    return res.status(400).json({ error: 'Choose stock-in or stock-out, enter a positive whole-number quantity and a reason.' });
  }
  const session = await mongoose.startSession();
  try {
    let item: any = null;
    let movement: any = null;
    let missing = false;
    let insufficient = false;
    let balanceLimitReached = false;
    await session.withTransaction(async () => {
      const filter: Record<string, unknown> = { item_id: id, active: true };
      const update = type === 'Stock In' ? { $inc: { quantity_on_hand: quantity } } : { $inc: { quantity_on_hand: -quantity } };
      if (type === 'Stock Out') filter.quantity_on_hand = { $gte: quantity };
      else filter.quantity_on_hand = { $lte: Number.MAX_SAFE_INTEGER - quantity };
      item = await InventoryItemModel.findOneAndUpdate(filter, update, { new: true, runValidators: true, session });
      if (!item) {
        const exists = await InventoryItemModel.findOne({ item_id: id, active: true }).session(session).select('quantity_on_hand').lean();
        missing = !exists;
        insufficient = Boolean(exists && type === 'Stock Out');
        balanceLimitReached = Boolean(exists && type === 'Stock In');
        return;
      }
      const movementId = makeId('move');
      const created = await InventoryMovementModel.create([{
        movement_id: movementId, item_id: item.item_id, item_name: item.name, movement_type: type,
        quantity, balance_after: item.quantity_on_hand, reason, reference,
        performed_by: req.user!.id, performed_by_name: req.user!.name || 'Administrator',
      }], { session });
      movement = created[0];
      await audit(session, req, type, item.item_id, quantity + ' ' + item.unit + ' · ' + reason);
    });
    if (missing) return res.status(404).json({ error: 'Inventory item not found.' });
    if (insufficient) return res.status(409).json({ error: 'Insufficient stock. Stock-out cannot make inventory negative.' });
    if (balanceLimitReached) return res.status(409).json({ error: 'Stock balance limit reached. This movement would exceed the maximum safe whole-number quantity.' });
    return res.status(201).json({ movement, item: { ...item.toObject(), id: item.item_id, low_stock: item.quantity_on_hand <= item.reorder_level } });
  } catch { return res.status(500).json({ error: 'Unable to record stock movement. No changes were committed.' }); }
  finally { await session.endSession(); }
});

inventoryRouter.get('/movements', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const filter: Record<string, unknown> = {};
    if (req.query.item_id) filter.item_id = clean(req.query.item_id, 100);
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        !Number.isSafeInteger(offset) || offset > Number.MAX_SAFE_INTEGER - limit) {
      return res.status(400).json({ error: 'Page must be a positive whole number and limit must be between 1 and 100.' });
    }
    const [total, items] = await Promise.all([
      InventoryMovementModel.countDocuments(filter),
      InventoryMovementModel.find(filter).sort({ created_at: -1, movement_id: -1 }).skip(offset).limit(limit).lean(),
    ]);
    return res.json({ items, page, limit, total, has_more: offset + items.length < total });
  } catch { return res.status(500).json({ error: 'Unable to load stock movement history.' }); }
});

inventoryRouter.delete('/items/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const id = clean(req.params.id, 100);
  const session = await mongoose.startSession();
  try {
    let item: any = null;
    let missing = false;
    let stockRemaining = false;
    await session.withTransaction(async () => {
      item = await InventoryItemModel.findOneAndUpdate(
        { item_id: id, active: true, quantity_on_hand: 0 }, { $set: { active: false } }, { new: true, session },
      );
      if (item) {
        await audit(session, req, 'Archived inventory item', id, item.name);
      } else {
        const existing = await InventoryItemModel.findOne({ item_id: id, active: true }).session(session).select('quantity_on_hand').lean();
        missing = !existing;
        stockRemaining = Boolean(existing && existing.quantity_on_hand > 0);
      }
    });
    if (missing) return res.status(404).json({ error: 'Inventory item not found.' });
    if (stockRemaining) return res.status(409).json({ error: 'Reconcile the remaining stock to zero with a recorded stock movement before archiving this item.' });
    if (!item) return res.status(404).json({ error: 'Inventory item not found.' });
    return res.json({ success: true });
  } catch { return res.status(500).json({ error: 'Unable to archive inventory item. No changes were committed.' }); }
  finally { await session.endSession(); }
});
