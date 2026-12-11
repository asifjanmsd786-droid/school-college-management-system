import mongoose from 'mongoose';
import dotenv from 'dotenv';

dotenv.config();

export interface MongoConnectionStatus {
  connected: boolean;
  state: 'connected' | 'connecting' | 'disconnected' | 'error';
  isAtlas: boolean;
  databaseName: string;
  host: string;
  uriMasked: string;
  error?: string;
  latencyMs?: number;
  collectionsCount?: number;
  collections?: { name: string; count: number }[];
  lastChecked: string;
}

let isInitialized = false;
let memoryServerInstance: any = null;

/**
 * Mask sensitive credentials from Mongo URI for safe display and logging
 */
export function maskMongoUri(uri: string): string {
  if (!uri) return 'Not Configured';
  try {
    return uri.replace(/\/\/([^:]+):([^@]+)@/, '//***:***@');
  } catch {
    return 'Masked Mongo URI';
  }
}

/**
 * Connect to MongoDB Atlas (or fallback embedded Mongo instance) using Mongoose
 */
export async function connectDB(): Promise<typeof mongoose> {
  const customUri = process.env.MONGODB_URI?.trim();
  const configuredDatabaseName = process.env.MONGODB_DATABASE?.trim();

  if (configuredDatabaseName && !/^[a-zA-Z0-9_-]{1,63}$/.test(configuredDatabaseName)) {
    throw new Error('MONGODB_DATABASE must be a valid MongoDB database name (1-63 letters, numbers, underscores, or hyphens).');
  }

  // If already connected, return mongoose
  if (mongoose.connection.readyState === 1) {
    return mongoose;
  }

  // Prevent multiple simultaneous connection attempts
  if (mongoose.connection.readyState === 2) {
    return mongoose;
  }

  mongoose.set('strictQuery', false);

  if (customUri && customUri.startsWith('mongodb')) {
    try {
      console.log(`[MongoDB] Connecting to MongoDB Atlas cluster at: ${maskMongoUri(customUri)}`);
      await mongoose.connect(customUri, {
        ...(configuredDatabaseName ? { dbName: configuredDatabaseName } : {}),
        serverSelectionTimeoutMS: 5000,
        socketTimeoutMS: 45000,
      });
      console.log(`[MongoDB] Connected successfully to MongoDB Atlas database: "${mongoose.connection.name}"`);
      isInitialized = true;
      return mongoose;
    } catch (err: any) {
      console.warn(`[MongoDB Atlas] Could not connect directly to provided MONGODB_URI (${err.message}). Starting reliable embedded MongoDB engine...`);
    }
  }

  throw new Error(
    'MONGODB_URI is missing or the configured MongoDB Atlas connection failed. Configure a valid MongoDB Atlas URI in the server environment.'
  );

}

/**
 * Get comprehensive MongoDB live server status and collection statistics
 */
export async function getMongoStatus(): Promise<MongoConnectionStatus> {
  const readyState = mongoose.connection.readyState;
  const isConnected = readyState === 1;
  const customUri = process.env.MONGODB_URI || '';
  const isAtlas = customUri.includes('mongodb+srv') || customUri.includes('.mongodb.net');

  let latencyMs = 0;
  let collections: { name: string; count: number }[] = [];

  if (isConnected && mongoose.connection.db) {
    try {
      const start = Date.now();
      await mongoose.connection.db.admin().ping();
      latencyMs = Date.now() - start;

      const collList = await mongoose.connection.db.listCollections().toArray();
      for (const col of collList) {
        try {
          const count = await mongoose.connection.db.collection(col.name).countDocuments();
          collections.push({ name: col.name, count });
        } catch {
          collections.push({ name: col.name, count: 0 });
        }
      }
    } catch (e) {
      console.warn('[MongoDB Status Check]:', e);
    }
  }

  return {
    connected: isConnected,
    state: isConnected ? 'connected' : readyState === 2 ? 'connecting' : 'disconnected',
    isAtlas,
    databaseName: mongoose.connection.name || 'shawan_school',
    host: mongoose.connection.host || 'localhost:27017',
    uriMasked: customUri ? maskMongoUri(customUri) : 'mongodb://localhost:27017/shawan_school (Local Engine)',
    latencyMs,
    collectionsCount: collections.length,
    collections,
    lastChecked: new Date().toISOString(),
  };
}
