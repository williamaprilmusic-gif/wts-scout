import { readFile } from 'node:fs/promises';

const requiredFiles = ['db/schema.sql', 'SETUP.md', 'README.md', '.github/workflows/ci.yml', 'api/_lib/ai.js'];
for (const file of requiredFiles) {
  try { await readFile(file, 'utf8'); } catch { throw new Error(`Missing required production file: ${file}`); }
}

for (const file of ['README.md', 'SETUP.md', 'package.json', 'db/schema.sql']) {
  const content = await readFile(file, 'utf8');
  if (/supabase/i.test(content)) throw new Error(`Supabase reference found in ${file}; WTS Scout must use the Vercel-first stack.`);
}

const requiredApiRoutes = [
  'api/auth.js',
  'api/health.js',
  'api/players.js',
  'api/watchlist.js',
  'api/workspaces.js',
  'api/notes.js',
  'api/reports.js',
  'api/scout.js',
  'api/media.js',
];
for (const file of requiredApiRoutes) {
  try { await readFile(file, 'utf8'); } catch { throw new Error(`Missing required API route: ${file}`); }
}

for (const file of requiredApiRoutes.filter(file => file !== 'api/health.js')) {
  const content = await readFile(file, 'utf8');
  if (!content.includes('assertSameOrigin')) throw new Error(`Missing same-origin protection in ${file}`);
}

for (const file of ['src/main.jsx', 'src/wts-api.js']) {
  const content = await readFile(file, 'utf8');
  if (/supabase/i.test(content)) throw new Error(`Supabase reference found in ${file}; use the WTS API client and Vercel-first stack.`);
}

const clientApi = await readFile('src/wts-api.js', 'utf8');
for (const marker of [
  'VITE_WTS_SCOUT_MODE',
  "PREVIEW_STORAGE_PREFIX = 'wts_scout_preview_v1'",
  "requestedMode === 'preview'",
  "requestedMode === 'demo' && import.meta.env.DEV",
]) {
  if (!clientApi.includes(marker)) throw new Error(`Preview isolation marker missing from src/wts-api.js: ${marker}`);
}
if (!clientApi.includes('export const wtsConfigured = !isPreviewMode')) {
  throw new Error('Production mode must remain the default client configuration.');
}

const authSource = await readFile('api/_lib/auth.js', 'utf8');
for (const marker of ['active_workspace_id', 'workspace_id = s.active_workspace_id']) {
  if (!authSource.includes(marker)) throw new Error(`Workspace-bound session marker missing from api/_lib/auth.js: ${marker}`);
}
const schema = await readFile('db/schema.sql', 'utf8');
if (!schema.includes('active_workspace_id')) throw new Error('Database schema is missing app_sessions.active_workspace_id.');
if (!schema.includes('create table if not exists media_assets')) throw new Error('Database schema is missing workspace-scoped media metadata.');
const mediaApi = await readFile('api/media.js', 'utf8');
for (const marker of ['handleUpload', 'requireAuth', 'workspace_id', 'access: \'private\'', 'onUploadCompleted']) {
  if (!mediaApi.includes(marker)) throw new Error(`Private media API is missing security marker: ${marker}`);
}
if (!mediaApi.includes('assertSameOrigin')) throw new Error('Private media API is missing same-origin protection.');

const packageJson = JSON.parse(await readFile('package.json', 'utf8'));
const dependencies = { ...(packageJson.dependencies ?? {}), ...(packageJson.devDependencies ?? {}) };
for (const dependency of ['@neondatabase/serverless', '@vercel/blob', 'zod']) {
  if (!dependencies[dependency]) throw new Error(`Missing required production dependency: ${dependency}`);
}

const setup = await readFile('SETUP.md', 'utf8');
for (const variable of ['DATABASE_URL', 'BLOB_STORE_ID', 'AI_GATEWAY_API_KEY', 'WTS_SCOUT_MODEL']) {
  if (!setup.includes(variable)) throw new Error(`SETUP.md does not document required server-side variable: ${variable}`);
}

const aiSource = await readFile('api/_lib/ai.js', 'utf8');
for (const marker of ['getScoutingAI', 'generateStructured', 'AI_GATEWAY_API_KEY', 'WTS_SCOUT_MODEL', 'ai-gateway.vercel.sh']) {
  if (!aiSource.includes(marker)) throw new Error(`AI Gateway provider interface missing marker: ${marker}`);
}

console.log('WTS Scout production architecture checks passed.');
