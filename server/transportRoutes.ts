import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { StudentModel } from './models/Student.ts';
import { TransportAssignmentModel, TransportRouteModel, TransportVehicleModel } from './models/Transport.ts';

export const transportRouter = express.Router();
transportRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
transportRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

type JsonBody = Record<string, unknown>;

class TransportOperationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'TransportOperationError';
  }
}

function bodyOf(req: AuthenticatedRequest): JsonBody {
  return req.body && typeof req.body === 'object' ? req.body as JsonBody : {};
}

function clean(value: unknown, maxLength = 140): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function dbReady(res: Response): boolean {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Transport service unavailable: database offline. No changes were saved.' });
  return false;
}

function errorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'number' ? error.code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

function respondWithFailure(res: Response, error: unknown, fallback: string) {
  if (error instanceof TransportOperationError) return res.status(error.status).json({ error: error.message });
  if (errorCode(error) === 11000) return res.status(409).json({ error: 'A duplicate active transport record already exists.' });
  if (/Transaction numbers are only allowed|replica set|mongos/i.test(errorMessage(error))) {
    return res.status(503).json({ error: 'Transport writes require MongoDB transaction support. No changes were committed.' });
  }
  return res.status(500).json({ error: fallback });
}

async function writeAudit(
  session: ClientSession,
  req: AuthenticatedRequest,
  action: string,
  targetType: string,
  targetId: string,
  details: string
): Promise<void> {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown',
    user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin',
    action,
    target_type: targetType,
    target_id: targetId,
    details,
    timestamp: new Date().toISOString(),
  }], { session });
}

transportRouter.get('/overview', async (_req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const [vehicles, routes, assignments] = await Promise.all([
      TransportVehicleModel.find({ active: true }).sort({ registration_no: 1 }).limit(500).lean(),
      TransportRouteModel.find({ active: true }).sort({ name: 1 }).limit(500).lean(),
      TransportAssignmentModel.find({ status: 'Active' }).sort({ student_name: 1 }).limit(5000).lean(),
    ]);
    return res.json({ vehicles, routes, assignments });
  } catch {
    return res.status(500).json({ error: 'Unable to load transport records.' });
  }
});

transportRouter.post('/vehicles', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const registration = clean(body.registration_no, 30).toUpperCase();
  const vehicleType = clean(body.vehicle_type, 60);
  const driverName = clean(body.driver_name, 100);
  const driverPhone = clean(body.driver_phone, 30);
  const capacity = Number(body.capacity);
  if (!registration || !vehicleType || !driverName || !Number.isInteger(capacity) || capacity < 1 || capacity > 200) {
    return res.status(400).json({ error: 'Registration, vehicle type, driver name and valid capacity are required.' });
  }

  const session = await mongoose.startSession();
  try {
    let responseVehicle: Record<string, unknown> | null = null;
    await session.withTransaction(async () => {
      const [created] = await TransportVehicleModel.create([{
        vehicle_id: makeId('veh'),
        registration_no: registration,
        vehicle_type: vehicleType,
        driver_name: driverName,
        driver_phone: driverPhone,
        capacity,
        active: true,
      }], { session });
      responseVehicle = created.toObject() as unknown as Record<string, unknown>;
      await writeAudit(session, req, 'TRANSPORT_VEHICLE_CREATED', 'TransportVehicle', created.vehicle_id, `Added vehicle ${registration}.`);
    });
    return res.status(201).json(responseVehicle);
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to add vehicle. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

transportRouter.post('/routes', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const name = clean(body.name, 100);
  const area = clean(body.area, 120);
  const vehicleId = clean(body.vehicle_id, 100);
  const fee = Number(body.monthly_fee);
  const pickupPoints = Array.isArray(body.pickup_points)
    ? [...new Set(body.pickup_points.map(point => clean(point, 100)).filter(Boolean))].slice(0, 40)
    : [];
  if (!name || !vehicleId || pickupPoints.length === 0 || !Number.isFinite(fee) || fee < 0) {
    return res.status(400).json({ error: 'Route name, vehicle, pickup points and a valid monthly fee are required.' });
  }

  const session = await mongoose.startSession();
  try {
    let responseRoute: Record<string, unknown> | null = null;
    await session.withTransaction(async () => {
      const vehicle = await TransportVehicleModel.findOne({ vehicle_id: vehicleId, active: true }).session(session).lean();
      if (!vehicle) throw new TransportOperationError(404, 'Active vehicle not found.');
      const vehicleRevision = Number(vehicle.route_assignment_revision || 0);
      const claimedVehicle = await TransportVehicleModel.findOneAndUpdate(
        { vehicle_id: vehicleId, active: true, $or: [
          { route_assignment_revision: vehicleRevision },
          { route_assignment_revision: { $exists: false } },
        ] },
        { $inc: { route_assignment_revision: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!claimedVehicle) throw new TransportOperationError(409, 'Vehicle route assignment changed. Refresh and try again.');
      const existingRoute = await TransportRouteModel.findOne({ vehicle_id: vehicleId, active: true }).session(session).select('_id').lean();
      if (existingRoute) throw new TransportOperationError(409, 'This vehicle already has an active route.');
      const [created] = await TransportRouteModel.create([{
        route_id: makeId('route'),
        name,
        area,
        pickup_points: pickupPoints,
        monthly_fee: fee,
        vehicle_id: vehicleId,
        vehicle_label: vehicle.registration_no,
        active: true,
        active_assignments_count: 0,
      }], { session });
      responseRoute = created.toObject() as unknown as Record<string, unknown>;
      await writeAudit(session, req, 'TRANSPORT_ROUTE_CREATED', 'TransportRoute', created.route_id, `Created route ${name}.`);
    });
    return res.status(201).json(responseRoute);
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to create route. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

transportRouter.post('/assignments', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const studentId = clean(body.student_id, 100);
  const routeId = clean(body.route_id, 100);
  const pickupPoint = clean(body.pickup_point, 100);
  if (!studentId || !routeId || !pickupPoint) {
    return res.status(400).json({ error: 'Student, route and pickup point are required.' });
  }

  const session = await mongoose.startSession();
  try {
    let responseAssignment: Record<string, unknown> | null = null;
    await session.withTransaction(async () => {
      const student = await StudentModel.findOne({ record_id: studentId }).session(session).lean();
      if (!student || !student.record_id || student.academic_status !== 'Active') {
        throw new TransportOperationError(404, 'Active student not found. Use the official student record ID.');
      }
      const studentRevision = Number(student.transport_assignment_revision || 0);
      const claimedStudent = await StudentModel.findOneAndUpdate(
        { record_id: student.record_id, $or: [
          { transport_assignment_revision: studentRevision },
          { transport_assignment_revision: { $exists: false } },
        ] },
        { $inc: { transport_assignment_revision: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!claimedStudent) throw new TransportOperationError(409, 'Student transport assignment is being updated. Refresh and try again.');
      const currentAssignment = await TransportAssignmentModel.findOne({
        student_id: student.record_id,
        status: 'Active',
      }).session(session).select('_id').lean();
      if (currentAssignment) throw new TransportOperationError(409, 'This student already has an active transport assignment.');
      const route = await TransportRouteModel.findOne({ route_id: routeId, active: true }).session(session).lean();
      if (!route || !route.pickup_points.includes(pickupPoint)) {
        throw new TransportOperationError(400, 'Choose a valid active route and one of its pickup points.');
      }
      const vehicle = await TransportVehicleModel.findOne({ vehicle_id: route.vehicle_id, active: true }).session(session).lean();
      if (!vehicle) throw new TransportOperationError(409, 'The route vehicle is inactive.');

      const reservedRoute = await TransportRouteModel.findOneAndUpdate(
        { route_id: routeId, active: true, active_assignments_count: { $lt: vehicle.capacity } },
        { $inc: { active_assignments_count: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!reservedRoute) throw new TransportOperationError(409, 'Vehicle capacity reached. Increase capacity or choose another route.');

      const [created] = await TransportAssignmentModel.create([{
        assignment_id: makeId('ta'),
        student_id: student.record_id,
        student_name: student.full_name,
        admission_no: student.admission_no,
        class_name: student.class_name,
        section: student.section,
        route_id: route.route_id,
        route_name: route.name,
        pickup_point: pickupPoint,
        status: 'Active',
      }], { session });
      responseAssignment = created.toObject() as unknown as Record<string, unknown>;
      await writeAudit(
        session, req, 'TRANSPORT_STUDENT_ASSIGNED', 'TransportAssignment', created.assignment_id,
        `Assigned ${student.full_name} to ${route.name}.`
      );
    });
    return res.status(201).json(responseAssignment);
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to assign student. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

transportRouter.post('/assignments/:id/cancel', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const assignment = await TransportAssignmentModel.findOneAndUpdate(
        { assignment_id: clean(req.params.id, 100), status: 'Active' },
        { $set: { status: 'Inactive' } },
        { returnDocument: 'after', session },
      ).lean();
      if (!assignment) throw new TransportOperationError(404, 'Active assignment not found.');

      const route = await TransportRouteModel.findOneAndUpdate(
        { route_id: assignment.route_id, active: true, active_assignments_count: { $gt: 0 } },
        { $inc: { active_assignments_count: -1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!route) throw new TransportOperationError(409, 'Route capacity could not be reconciled. Cancellation was not saved.');
      await writeAudit(
        session, req, 'TRANSPORT_ASSIGNMENT_CANCELLED', 'TransportAssignment', assignment.assignment_id,
        `Cancelled transport for ${assignment.student_name}.`
      );
    });
    return res.json({ success: true, message: 'Transport assignment cancelled.' });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to cancel assignment. No changes were committed.');
  } finally {
    await session.endSession();
  }
});
