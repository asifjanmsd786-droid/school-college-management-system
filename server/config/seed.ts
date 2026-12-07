import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import {
  UserModel,
  StudentModel,
  TeacherModel,
  ParentModel,
  ClassModel,
  SectionModel,
  SubjectModel,
  EnrollmentModel,
  computeActiveEnrollmentKey,
  TeacherAssignmentModel,
  AttendanceModel,
  ExamModel,
  ResultModel,
  FeeModel,
  FeePaymentModel,
  AdmissionModel,
  computeAdmissionDedupeKey,
  TimetableModel,
  AnnouncementModel,
  SchoolEventModel,
  GalleryModel,
  ContactMessageModel,
  NotificationModel,
  AuditLogModel,
  SchoolSettingsModel,
  DEFAULT_SCHOOL_SETTINGS,
  DataMigrationModel,
} from '../models/index.ts';
import { isProductionEnvironment } from './runtime.ts';

/**
 * Seeds and migrates data from data/db.json into MongoDB Atlas collections.
 * Ensures the database is fully seeded with realistic and complete operational data.
 */
export function isLocalSeedBlocked(): boolean {
  const rawMongoUri = String(process.env.MONGODB_URI || '').trim();
  const isAtlasClusterUri =
    rawMongoUri.startsWith('mongodb+srv://') || rawMongoUri.includes('.mongodb.net');

  // Production and Atlas are always blocked. No environment override may import local fixtures there.
  if (isProductionEnvironment() || isAtlasClusterUri) {
    return true;
  }

  // Explicit disable always blocks local seeding.
  if (process.env.DISABLE_AUTO_SEED === 'true') {
    return true;
  }

  // Explicit opt-in is permitted only for non-production, non-Atlas local/test databases.
  if (process.env.DISABLE_AUTO_SEED === 'false' || process.env.ALLOW_PRODUCTION_SEED === 'true') {
    return false;
  }

  return false;
}

export async function seedMongoFromLocal(): Promise<{ success: boolean; counts: Record<string, number> }> {
  if (isLocalSeedBlocked()) {
    throw new Error(
      '[Fresh-Start Guard] Importing or seeding from local data/db.json is disabled for production and MongoDB Atlas databases.'
    );
  }
  const counts: Record<string, number> = {};
  const dataPath = process.env.DB_FILE_PATH
    ? path.resolve(process.env.DB_FILE_PATH)
    : path.resolve(process.cwd(), 'data', 'db.json');

  let localData: any = null;
  if (fs.existsSync(dataPath)) {
    try {
      const raw = fs.readFileSync(dataPath, 'utf-8');
      localData = JSON.parse(raw);
    } catch (e) {
      console.warn('[Mongo Seed] Could not read db.json:', e);
    }
  }

  // Reconcile legacy index definitions safely before upserting/backfilling
  try {
    const enrIndexes = await EnrollmentModel.collection.indexes();
    const legacyEnrIdx = enrIndexes.find(
      (idx: any) => idx.name === 'student_id_1_academic_year_1' && idx.unique === true
    );
    if (legacyEnrIdx) {
      await EnrollmentModel.collection.dropIndex('student_id_1_academic_year_1');
      await EnrollmentModel.syncIndexes();
    }
  } catch {
    // Collection may not exist yet on fresh DB