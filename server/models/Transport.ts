import mongoose, { Schema, type Document } from 'mongoose';

export interface ITransportVehicle extends Document {
  vehicle_id: string;
  registration_no: string;
  vehicle_type: string;
  capacity: number;
  driver_name: string;
  driver_phone: string;
  route_assignment_revision: number;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface ITransportRoute extends Document {
  route_id: string;
  name: string;
  area: string;
  pickup_points: string[];
  monthly_fee: number;
  vehicle_id: string;
  vehicle_label: string;
  active: boolean;
  active_assignments_count: number;
  capacity_revision: number;
  created_at: Date;
  updated_at: Date;
}

export interface ITransportAssignment extends Document {
  assignment_id: string;
  student_id: string;
  student_name: string;
  admission_no: string;
  class_name: string;
  section: string;
  route_id: string;
  route_name: string;
  pickup_point: string;
  status: 'Active' | 'Inactive';
  created_at: Date;
  updated_at: Date;
}

const VehicleSchema = new Schema<ITransportVehicle>({
  vehicle_id: { type: String, required: true, unique: true, trim: true },
  registration_no: { type: String, required: true, trim: true, uppercase: true },
  vehicle_type: { type: String, required: true, trim: true },
  capacity: { type: Number, required: true, min: 1, max: 200 },
  driver_name: { type: String, required: true, trim: true },
  driver_phone: { type: String, default: '' },
  route_assignment_revision: { type: Number, default: 0, min: 0 },
  active: { type: Boolean, default: true, index: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
VehicleSchema.index({ registration_no: 1 }, { unique: true });

const RouteSchema = new Schema<ITransportRoute>({
  route_id: { type: String, required: true, unique: true, trim: true },
  name: { type: String, required: true, trim: true },
  area: { type: String, default: '' },
  pickup_points: { type: [String], default: [] },
  monthly_fee: { type: Number, required: true, min: 0 },
  vehicle_id: { type: String, required: true, index: true },
  vehicle_label: { type: String, required: true },
  active: { type: Boolean, default: true, index: true },
  active_assignments_count: { type: Number, required: true, min: 0, default: 0 },
  capacity_revision: { type: Number, default: 0 },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
RouteSchema.index(
  { vehicle_id: 1 },
  { unique: true, partialFilterExpression: { active: true }, name: 'uniq_active_vehicle_route' }
);

const AssignmentSchema = new Schema<ITransportAssignment>({
  assignment_id: { type: String, required: true, unique: true, trim: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  admission_no: { type: String, default: '' },
  class_name: { type: String, default: '' },
  section: { type: String, default: '' },
  route_id: { type: String, required: true, index: true },
  route_name: { type: String, required: true },
  pickup_point: { type: String, required: true },
  status: { type: String, enum: ['Active', 'Inactive'], default: 'Active', index: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
AssignmentSchema.index(
  { student_id: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: 'Active' }, name: 'uniq_active_student_transport' }
);

export const TransportVehicleModel =
  mongoose.models.TransportVehicle || mongoose.model<ITransportVehicle>('TransportVehicle', VehicleSchema);
export const TransportRouteModel =
  mongoose.models.TransportRoute || mongoose.model<ITransportRoute>('TransportRoute', RouteSchema);
export const TransportAssignmentModel =
  mongoose.models.TransportAssignment || mongoose.model<ITransportAssignment>('TransportAssignment', AssignmentSchema);
