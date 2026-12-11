import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectDB } from './server/config/db';
import { initializeAdminAccount } from './server/config/initializeAdmin';
import { router as apiRouter } from './server/routes';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env') });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  // Connect to MongoDB Atlas and migrate explicitly provided local seed data when appropriate
  try {
    // Legacy db.json migration/demo seeding is deliberately not part of normal startup.
    // Run a separately reviewed migration only after a backup and explicit approval.
    await connectDB();
    await initializeAdminAccount();
  } catch (err: any) {
    console.error('[MongoDB Error] Database initialization failed:', err.message);
    process.exit(1);
  }

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  // Railway readiness check: report healthy only while MongoDB is connected.
  app.get('/api/health', (_req, res) => {
    const databaseConnected = mongoose.connection.readyState === 1;
    res.status(databaseConnected ? 200 : 503).json({
      status: databaseConnected ? 'ok' : 'degraded',
      database: databaseConnected ? 'connected' : 'disconnected',
    });
  });

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // CORS and Preflight handling. Only explicitly configured frontend origins are trusted.
  const allowedOrigins = new Set(
    (process.env.CLIENT_URL || 'http://localhost:5173')
      .split(',')
      .map((value) => value.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    res.vary('Origin');

    if (origin) {
      if (!allowedOrigins.has(origin)) {
        return res.status(403).json({ error: 'Origin not allowed by CORS' });
      }
      res.header('Access-Control-Allow-Origin', origin);
      res.header('Access-Control-Allow-Credentials', 'true');
    }

    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Request logger for API calls
  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) {
      console.log(`[API] ${req.method} ${req.path}`);
    }
    next();
  });

  // Mount API Router
  app.use('/api', apiRouter);

  // Serve image assets statically
  app.use('/src/assets', express.static(path.resolve(__dirname, '../frontend/src/assets')));
  const uploadsDir = process.env.UPLOAD_STORAGE_DIR?.trim()
    ? path.resolve(process.env.UPLOAD_STORAGE_DIR)
    : path.resolve(__dirname, '..', 'data', 'uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  app.use('/uploads', express.static(uploadsDir));

  const frontendDistPath = path.resolve(__dirname, '../frontend/dist');
  if (isProd && fs.existsSync(frontendDistPath)) {
    app.use(express.static(frontendDistPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.resolve(frontendDistPath, 'index.html'));
    });
  } else if (isProd) {
    console.warn('Frontend build not found. Run `npm run build` from the project root.');
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Backend] Shawan School and College API running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(err => {
  console.error('Fatal server startup failure:', err);
  process.exit(1);
});
