import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';

const source = 'dist';
const destination = 'public';

if (!existsSync(source)) {
  throw new Error('Vite output directory "dist" is missing. Run the frontend build first.');
}

rmSync(destination, { recursive: true, force: true });
mkdirSync(destination, { recursive: true });
cpSync(source, destination, { recursive: true });
console.log('Prepared Vercel static assets in public/.');
