import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const distPath = path.resolve(root, 'dist');
const publicPath = path.resolve(root, 'public');
const indexPath = path.resolve(distPath, 'index.html');

if (!fs.existsSync(indexPath)) {
  throw new Error('Vite build output dist/index.html is missing. Run npm run build first.');
}

fs.rmSync(publicPath, { recursive: true, force: true });
fs.mkdirSync(publicPath, { recursive: true });
fs.cpSync(distPath, publicPath, { recursive: true });
console.log('Prepared Vercel static output in public/.');
