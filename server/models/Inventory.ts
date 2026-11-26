import mongoose, { Schema, Document } from 'mongoose';

export type InventoryMovementType = 'Stock In' | 'Stock Out';

export interface IInventoryItem extends Document {
  item_id: string; name: string; category: string; unit: string; description?: string;
  location?: string; quantity_on_hand: number; reorder_level: number; active: boolean;
  created_at: Date; updated_at: Date;
}
const InventoryItemSchema = new Schema<IInventoryItem>({
  item_id: { type: String, required: true, unique: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  category: { type: String, required: true, trim: true, maxlength: 80, index: true },
  unit: { type: String, required: true, trim: true, maxlength: 30 },
  description: { type: String, default: '', maxlength: 1000 },
  location: { type: String, default: '', maxlength: 120 },
  quantity_on_hand: { type: Number, required: true, min: 0, default: 0 },
  reorder_level: { type: Number, required: true, min: 0, default: 0 },
  active: { type: Boolean, default: true, index: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
InventoryItemSchema.index({ name: 1, category: 1 });
export const InventoryItemModel = mongoose.models.InventoryItem || mongoose.model<IInventoryItem>('InventoryItem', InventoryItemSchema);

export interface IInventoryMovement extends Document {
  movement_id: string; item_id: string; item_name: string; movement_type: InventoryMovementType;
  quantity: number; balance_after: number; reason: string; reference?: string;
  performed_by: string; performed_by_name: string; created_at: Date;
}
const InventoryMovementSchema = new Schema<IInventoryMovement>({
  movement_id: { type: String, required: true, unique: true, index: true },
  item_id: { type: String, required: true, index: true },
  item_name: { type: String, required: true, trim: true },
  movement_type: { type: String, enum: ['Stock In', 'Stock Out'], required: true },
  quantity: { type: Number, required: true, min: 1 },
  balance_after: { type: Number, required: true, min: 0 },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  reference: { type: String, default: '', maxlength: 120 },
  performed_by: { type: String, required: true },
  performed_by_name: { type: String, required: true },
  created_at: { type: Date, default: Date.now, index: true },
}, { autoIndex: false });
InventoryMovementSchema.index({ item_id: 1, created_at: -1 });
export const InventoryMovementModel = mongoose.models.InventoryMovement || mongoose.model<IInventoryMovement>('InventoryMovement', InventoryMovementSchema);
