import express, { type Response } from 'express';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, LibraryLoanModel, TransportAssignmentModel, QrAttendanceTokenModel } from './models/index.ts';

export const studentResourcesRouter = express.Router();
studentResourcesRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
studentResourcesRouter.use(authenticateToken, requireRole(['student', 'parent']));

async function getLiveParentStudentFilters(userId:string){
  const parentIdentity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId)&&/^[a-fA-F0-9]{24}$/.test(userId))parentIdentity.push({_id:new mongoose.Types.ObjectId(userId)});
  const parent=await UserModel.findOne({$and:[{$or:parentIdentity},{role:'parent'},{status:'active'}]})
    .select('record_id linked_id linked_student_ids').lean();
  if(!parent)return null;
  const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
  const linkedIds=Array.from(new Set([
    ...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),
    String(parent.linked_id||''),
  ].map(value=>value.trim()).filter(Boolean)));
  if(!linkedIds.length)return [];
  const studentIdentity:Record<string,unknown>[]=[{record_id:{$in:linkedIds}}];
  const objectIds=linkedIds.filter(id=>mongoose.Types.ObjectId.isValid(id)&&/^[a-fA-F0-9]{24}$/.test(id)).map(id=>new mongoose.Types.ObjectId(id));
  if(objectIds.length)studentIdentity.push({_id:{$in:objectIds}});
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:studentIdentity},{academic_status:'Active'}]}];
}

// Student access must use the current MongoDB account link, never a stale JWT linked_id.
async function getLiveStudentOwnershipFilters(userId:string):Promise<Record<string,unknown>[]|null>{
  const identity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId)&&/^[a-fA-F0-9]{24}$/.test(userId))identity.push({_id:new mongoose.Types.ObjectId(userId)});
  const liveUser=await UserModel.findOne({$and:[{$or:identity},{role:'student'},{status:'active'}]})
    .select('record_id linked_id').lean();
  if(!liveUser)return null;
  const userIds=Array.from(new Set([userId,String(liveUser.record_id||''),String((liveUser as any)._id||'')].filter(Boolean)));
  // If the account already owns a student record, do not broaden access through
  // a second legacy linked_id record.
  const ownedStudent=await StudentModel.findOne({user_id:{$in:userIds},academic_status:'Active'}).select('_id').lean();
  if(ownedStudent)return [{user_id:{$in:userIds},academic_status:'Active'}];

  const filters:Record<string,unknown>[]=[];
  const liveLinkedId=String(liveUser.linked_id||'').trim();
  if(liveLinkedId){
    const linkedIdentity:Record<string,unknown>[]=[{record_id:liveLinkedId},{admission_no:liveLinkedId}];
    if(mongoose.Types.ObjectId.isValid(liveLinkedId)&&/^[a-fA-F0-9]{24}$/.test(liveLinkedId))linkedIdentity.push({_id:new mongoose.Types.ObjectId(liveLinkedId)});
    filters.push({$and:[
      {$or:linkedIdentity},
      {$or:[{user_id:{$exists:false}},{user_id:null},{user_id:{$in:userIds}}]},
      {academic_status:'Active'},
    ]});
  }
  return filters;
}



studentResourcesRouter.post('/qr-token', async (req: AuthenticatedRequest, res: Response) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ error: 'QR attendance is temporarily unavailable.' });
  }
  const user = req.user;
  const studentId = String(req.body?.student_id || '').trim();
  if (!user || !studentId) return res.status(400).json({ error: 'A student ID is required.' });

  try {
    let ownershipFilters:Record<string,unknown>[]=[];
    if(user.role==='student'){
      const liveFilters=await getLiveStudentOwnershipFilters(user.id);
      if(liveFilters===null)return res.status(403).json({error:'An active student account is required.'});
      ownershipFilters=liveFilters;
    }else if(user.role==='parent'){
      const liveFilters=await getLiveParentStudentFilters(user.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      ownershipFilters=liveFilters;
    }
    const student = ownershipFilters.length
      ? await StudentModel.findOne({
          $and: [
            { $or: ownershipFilters },
            { $or: [{ record_id: studentId }, { admission_no: studentId }, ...(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId) ? [{ _id: new mongoose.Types.ObjectId(studentId) }] : [])] },
          ],
        }).lean()
      : null;
    if (!student || student.academic_status !== 'Active') {
      return res.status(403).json({ error: 'An active linked student profile is required.' });
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 90_000);
    const canonicalStudentId = String(student.record_id || student._id);

    // Replace the active token atomically. Without a transaction, two refreshes can
    // interleave their delete/create steps and the earlier request may return a token
    // that the later request has already deleted.
    const session = await mongoose.startSession();
    try {
      // Do not use withTransaction's automatic callback retry here: retrying a
      // competing refresh could let both overlapping requests report success.
      session.startTransaction();
      await QrAttendanceTokenModel.deleteMany(
        { student_id: canonicalStudentId, used_at: { $exists: false } },
        { session },
      );
      await QrAttendanceTokenModel.create([{
        token_hash: tokenHash,
        student_id: canonicalStudentId,
        issued_by_user_id: user.id,
        expires_at: expiresAt,
      }], { session });
      await session.commitTransaction();
    } catch (transactionError) {
      if (session.inTransaction()) await session.abortTransaction();
      throw transactionError;
    } finally {
      await session.endSession();
    }
    return res.status(201).json({
      qr_value: `SHW-ATTENDANCE:${rawToken}`,
      expires_at: expiresAt.toISOString(),
      expires_in_seconds: 90,
    });
  } catch (error: any) {
    if (error?.code === 11000 || error?.code === 112 || error?.hasErrorLabel?.('TransientTransactionError')) {
      return res.status(409).json({ error: 'A live attendance QR was generated in another request. Refresh and try again.' });
    }
    return res.status(500).json({ error: 'Unable to generate a secure attendance QR code.' });
  }
});

studentResourcesRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ error: 'Student resources are temporarily unavailable.' });
  }

  const user = req.user;
  if (!user) return res.status(401).json({ error: 'Authentication required.' });

  try {
    let ownershipFilters:Record<string,unknown>[]=[];
    if(user.role==='student'){
      const liveFilters=await getLiveStudentOwnershipFilters(user.id);
      if(liveFilters===null)return res.status(403).json({error:'An active student account is required.'});
      ownershipFilters=liveFilters;
    }else{
      const liveFilters=await getLiveParentStudentFilters(user.id);
      if(liveFilters===null)return res.status(403).json({error:'An active parent account is required.'});
      ownershipFilters=liveFilters;
    }

    if (!ownershipFilters.length) {
      return res.json({ students: [], loans: [], transport: [] });
    }

    const students = await StudentModel.find({ $or: ownershipFilters }).select(
      'record_id admission_no full_name class_name section academic_status user_id parent_user_id'
    ).limit(20).lean();

    const studentIds = students.flatMap(student => [
      String(student.record_id || ''),
      String(student._id || ''),
    ]).filter(Boolean);
    if (!studentIds.length) return res.json({ students: [], loans: [], transport: [] });

    const [loans, transport] = await Promise.all([
      LibraryLoanModel.find({ student_id: { $in: studentIds } })
        .select('loan_id book_title issued_at due_date returned_at status')
        .sort({ issued_at: -1 }).limit(100).lean(),
      TransportAssignmentModel.find({ student_id: { $in: studentIds }, status: 'Active' })
        .select('assignment_id route_name pickup_point status')
        .sort({ created_at: -1 }).limit(20).lean(),
    ]);

    return res.json({
      students: students.map(student => ({
        id: String(student.record_id || student._id),
        full_name: student.full_name,
        admission_no: student.admission_no,
        class_name: student.class_name,
        section: student.section,
        academic_status: student.academic_status,
      })),
      loans,
      transport,
    });
  } catch {
    return res.status(500).json({ error: 'Unable to load your library and transport records.' });
  }
});
