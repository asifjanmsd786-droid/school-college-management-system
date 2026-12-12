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

async function claimVehicleRouteRevision(session: ClientSession, vehicleId: string) {
  const vehicle = await TransportVehicleModel.findOne({ vehicle_id: vehicleId, active: true }).session(session).lean();
  if (!vehicle) throw new TransportOperationError(404, 'Active vehicle not found.');
  const revision = Number(vehicle.route_assignment_revision || 0);
  const claimed = await TransportVehicleModel.findOneAndUpdate(
    {
      vehicle_id: vehicleId,
      active: true,
      $or: [
        { route_assignment_revision: revision },
        { route_assignment_revision: { $exists: false } },
      ],
    },
    { $inc: { route_assignment_revision: 1 } },
    { returnDocument: 'after', session },
  ).lean();
  if (!claimed) throw new TransportOperationError(409, 'Vehicle configuration changed. Refresh and try again.');
  return claimed;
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

transportRouter.patch('/vehicles/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const updates: Record<string, unknown> = {};
  if (body.registration_no !== undefined) updates.registration_no = clean(body.registration_no, 30).toUpperCase();
  if (body.vehicle_type !== undefined) updates.vehicle_type = clean(body.vehicle_type, 60);
  if (body.driver_name !== undefined) updates.driver_name = clean(body.driver_name, 100);
  if (body.driver_phone !== undefined) updates.driver_phone = clean(body.driver_phone, 30);
  if (body.capacity !== undefined) updates.capacity = Number(body.capacity);
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'Provide at least one vehicle field to update.' });
  if ('registration_no' in updates && !updates.registration_no) return res.status(400).json({ error: 'Registration number cannot be empty.' });
  if ('vehicle_type' in updates && !updates.vehicle_type) return res.status(400).json({ error: 'Vehicle type cannot be empty.' });
  if ('driver_name' in updates && !updates.driver_name) return res.status(400).json({ error: 'Driver name cannot be empty.' });
  if ('capacity' in updates && (typeof updates.capacity !== 'number' || !Number.isInteger(updates.capacity) || updates.capacity < 1 || updates.capacity > 200)) {
    return res.status(400).json({ error: 'Vehicle capacity must be a whole number between 1 and 200.' });
  }

  const session = await mongoose.startSession();
  try {
    let responseVehicle: Record<string, unknown> | null = null;
    await session.withTransaction(async () => {
      const vehicle = await TransportVehicleModel.findOne({ vehicle_id: clean(req.params.id, 100), active: true }).session(session).lean();
      if (!vehicle) throw new TransportOperationError(404, 'Active vehicle not found.');
      const activeRoute = await TransportRouteModel.findOne({ vehicle_id: vehicle.vehicle_id, active: true }).session(session).lean();
      if (activeRoute && 'capacity' in updates) {
        const actualAssignments = await TransportAssignmentModel.countDocuments({ route_id: activeRoute.route_id, status: 'Active' }).session(session);
        if (actualAssignments !== Number(activeRoute.active_assignments_count || 0)) {
          throw new TransportOperationError(409, 'Route assignment count is inconsistent. Reconcile the route before changing vehicle capacity.');
        }
        const routeRevision = Number(activeRoute.capacity_revision || 0);
        const lockedRoute = await TransportRouteModel.findOneAndUpdate(
          {
            route_id: activeRoute.route_id,
            active: true,
            $or: [
              { capacity_revision: routeRevision },
              { capacity_revision: { $exists: false } },
            ],
          },
          { $inc: { capacity_revision: 1 } },
          { returnDocument: 'after', session },
        ).lean();
        if (!lockedRoute) throw new TransportOperationError(409, 'Route assignments changed. Refresh and try again.');
        if (Number(updates.capacity) < actualAssignments) {
          throw new TransportOperationError(409, `Capacity cannot be lower than the ${actualAssignments} active student assignments.`);
        }
      }
      const revision = Number(vehicle.route_assignment_revision || 0);
      const updated = await TransportVehicleModel.findOneAndUpdate(
        {
          vehicle_id: vehicle.vehicle_id,
          active: true,
          $or: [
            { route_assignment_revision: revision },
            { route_assignment_revision: { $exists: false } },
          ],
        },
        { $set: updates, $inc: { route_assignment_revision: 1 } },
        { returnDocument: 'after', runValidators: true, session },
      ).lean();
      if (!updated) throw new TransportOperationError(409, 'Vehicle changed during this update. Refresh and try again.');
      if (typeof updates.registration_no === 'string') {
        await TransportRouteModel.findOneAndUpdate(
          { vehicle_id: vehicle.vehicle_id, active: true },
          { $set: { vehicle_label: updates.registration_no } },
          { session },
        );
      }
      responseVehicle = updated;
      await writeAudit(session, req, 'TRANSPORT_VEHICLE_UPDATED', 'TransportVehicle', vehicle.vehicle_id, `Updated vehicle ${updated.registration_no}.`);
    });
    return res.json(responseVehicle);
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to update vehicle. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

transportRouter.delete('/vehicles/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const vehicle = await TransportVehicleModel.findOne({ vehicle_id: clean(req.params.id, 100), active: true }).session(session).lean();
      if (!vehicle) throw new TransportOperationError(404, 'Active vehicle not found.');
      const activeRoute = await TransportRouteModel.findOne({ vehicle_id: vehicle.vehicle_id, active: true }).session(session).lean();
      if (activeRoute) throw new TransportOperationError(409, 'Deactivate the vehicle route after all assignments are cancelled, then deactivate the vehicle.');
      const routeIds = await TransportRouteModel.find({ vehicle_id: vehicle.vehicle_id }).session(session).distinct('route_id');
      const activeAssignments = routeIds.length
        ? await TransportAssignmentModel.countDocuments({ route_id: { $in: routeIds }, status: 'Active' }).session(session)
        : 0;
      if (activeAssignments > 0) throw new TransportOperationError(409, 'Vehicle still has active student assignments.');
      const revision = Number(vehicle.route_assignment_revision || 0);
      const deactivated = await TransportVehicleModel.findOneAndUpdate(
        {
          vehicle_id: vehicle.vehicle_id,
          active: true,
          $or: [
            { route_assignment_revision: revision },
            { route_assignment_revision: { $exists: false } },
          ],
        },
        { $set: { active: false }, $inc: { route_assignment_revision: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!deactivated) throw new TransportOperationError(409, 'Vehicle changed during deactivation. Refresh and try again.');
      await writeAudit(session, req, 'TRANSPORT_VEHICLE_DEACTIVATED', 'TransportVehicle', vehicle.vehicle_id, `Deactivated vehicle ${vehicle.registration_no}.`);
    });
    return res.json({ success: true, message: 'Vehicle deactivated. Its historical records were retained.' });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to deactivate vehicle. No changes were committed.');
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

transportRouter.patch('/routes/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const routeId = clean(req.params.id, 100);
  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) updates.name = clean(body.name, 100);
  if (body.area !== undefined) updates.area = clean(body.area, 120);
  if (body.monthly_fee !== undefined) updates.monthly_fee = Number(body.monthly_fee);
  if (body.pickup_points !== undefined) {
    updates.pickup_points = Array.isArray(body.pickup_points)
      ? [...new Set(body.pickup_points.map(point => clean(point, 100)).filter(Boolean))].slice(0, 40)
      : [];
  }
  if (body.vehicle_id !== undefined) updates.vehicle_id = clean(body.vehicle_id, 100);
  if (Object.keys(updates).length === 0) return res.status(400).json({ error: 'Provide at least one route field to update.' });
  if ('name' in updates && !updates.name) return res.status(400).json({ error: 'Route name cannot be empty.' });
  if ('monthly_fee' in updates && (typeof updates.monthly_fee !== 'number' || !Number.isFinite(updates.monthly_fee) || updates.monthly_fee < 0)) {
    return res.status(400).json({ error: 'Monthly fee must be a valid non-negative amount.' });
  }
  if ('pickup_points' in updates && (!Array.isArray(updates.pickup_points) || updates.pickup_points.length === 0)) {
    return res.status(400).json({ error: 'A route must have at least one pickup point.' });
  }
  if ('vehicle_id' in updates && !updates.vehicle_id) return res.status(400).json({ error: 'Select an active vehicle.' });

  const session = await mongoose.startSession();
  try {
    let responseRoute: Record<string, unknown> | null = null;
    await session.withTransaction(async () => {
      const route = await TransportRouteModel.findOne({ route_id: routeId, active: true }).session(session).lean();
      if (!route) throw new TransportOperationError(404, 'Active route not found.');
      const actualAssignments = await TransportAssignmentModel.find({ route_id: routeId, status: 'Active' }).session(session).select('pickup_point').lean();
      if (actualAssignments.length !== Number(route.active_assignments_count || 0)) {
        throw new TransportOperationError(409, 'Route assignment count is inconsistent. Reconcile the route before editing it.');
      }
      if ('pickup_points' in updates) {
        const nextPoints = Array.isArray(updates.pickup_points)
          ? updates.pickup_points.filter((point): point is string => typeof point === 'string')
          : [];
        if (actualAssignments.some(assignment => !nextPoints.includes(assignment.pickup_point))) {
          throw new TransportOperationError(409, 'Pickup points currently used by active students cannot be removed.');
        }
      }
      let nextVehicleLabel = route.vehicle_label;
      const nextVehicleId = typeof updates.vehicle_id === 'string' ? updates.vehicle_id : route.vehicle_id;
      if (nextVehicleId !== route.vehicle_id) {
        if (actualAssignments.length > 0) throw new TransportOperationError(409, 'Cancel active student assignments before moving a route to another vehicle.');
        await claimVehicleRouteRevision(session, route.vehicle_id);
        const nextVehicle = await claimVehicleRouteRevision(session, nextVehicleId);
        const occupiedRoute = await TransportRouteModel.findOne({
          vehicle_id: nextVehicleId,
          active: true,
          route_id: { $ne: routeId },
        }).session(session).select('_id').lean();
        if (occupiedRoute) throw new TransportOperationError(409, 'The selected vehicle already has an active route.');
        nextVehicleLabel = nextVehicle.registration_no;
        updates.vehicle_label = nextVehicleLabel;
      }
      const revision = Number(route.capacity_revision || 0);
      const updated = await TransportRouteModel.findOneAndUpdate(
        {
          route_id: routeId,
          active: true,
          $or: [
            { capacity_revision: revision },
            { capacity_revision: { $exists: false } },
          ],
        },
        { $set: updates, $inc: { capacity_revision: 1 } },
        { returnDocument: 'after', runValidators: true, session },
      ).lean();
      if (!updated) throw new TransportOperationError(409, 'Route assignments or details changed during this update. Refresh and try again.');
      responseRoute = updated;
      await writeAudit(session, req, 'TRANSPORT_ROUTE_UPDATED', 'TransportRoute', routeId, `Updated route ${updated.name}.`);
    });
    return res.json(responseRoute);
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to update route. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

transportRouter.delete('/routes/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const routeId = clean(req.params.id, 100);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const route = await TransportRouteModel.findOne({ route_id: routeId, active: true }).session(session).lean();
      if (!route) throw new TransportOperationError(404, 'Active route not found.');
      const actualAssignments = await TransportAssignmentModel.countDocuments({ route_id: routeId, status: 'Active' }).session(session);
      if (actualAssignments !== Number(route.active_assignments_count || 0)) {
        throw new TransportOperationError(409, 'Route assignment count is inconsistent. Reconcile the route before deactivation.');
      }
      if (actualAssignments > 0) throw new TransportOperationError(409, 'Cancel all active student assignments before deactivating this route.');
      await claimVehicleRouteRevision(session, route.vehicle_id);
      const revision = Number(route.capacity_revision || 0);
      const deactivated = await TransportRouteModel.findOneAndUpdate(
        {
          route_id: routeId,
          active: true,
          $or: [
            { capacity_revision: revision },
            { capacity_revision: { $exists: false } },
          ],
        },
        { $set: { active: false }, $inc: { capacity_revision: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!deactivated) throw new TransportOperationError(409, 'Route assignments changed during deactivation. Refresh and try again.');
      await writeAudit(session, req, 'TRANSPORT_ROUTE_DEACTIVATED', 'TransportRoute', routeId, `Deactivated route ${route.name}.`);
    });
    return res.json({ success: true, message: 'Route deactivated. Historical assignments were retained.' });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to deactivate route. No changes were committed.');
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

      const routeRevision = Number(route.capacity_revision || 0);
      const reservedRoute = await TransportRouteModel.findOneAndUpdate(
        {
          route_id: routeId,
          active: true,
          active_assignments_count: { $lt: vehicle.capacity },
          $or: [
            { capacity_revision: routeRevision },
            { capacity_revision: { $exists: false } },
          ],
        },
        { $inc: { active_assignments_count: 1, capacity_revision: 1 } },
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

      const currentRoute = await TransportRouteModel.findOne({ route_id: assignment.route_id, active: true }).session(session).lean();
      if (!currentRoute) throw new TransportOperationError(409, 'Route capacity could not be reconciled. Cancellation was not saved.');
      const routeRevision = Number(currentRoute.capacity_revision || 0);
      const route = await TransportRouteModel.findOneAndUpdate(
        {
          route_id: assignment.route_id,
          active: true,
          active_assignments_count: { $gt: 0 },
          $or: [
            { capacity_revision: routeRevision },
            { capacity_revision: { $exists: false } },
          ],
        },
        { $inc: { active_assignments_count: -1, capacity_revision: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!route) throw new TransportOperationError(409, 'Route capacity changed. Cancellation was not saved; refresh and retry.');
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
