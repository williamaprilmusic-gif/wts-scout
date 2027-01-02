import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { hashPassword, verifyPassword, assertSameOrigin, authErrorStatus } from '../api/_lib/auth.js';

const password = 'WTS Scout test password 2026!';
const encoded = await hashPassword(password);
assert.equal(await verifyPassword(password, encoded), true, 'valid password should verify');
assert.equal(await verifyPassword('wrong password', encoded), false, 'wrong password should fail');
assert.equal(await verifyPassword('short', encoded), false, 'invalid password should fail safely');

const sameOriginRequest = {
  method: 'POST',
  url: 'https://wts-scout.example/api/auth',
  headers: new Headers({ origin: 'https://wts-scout.example', 'sec-fetch-site': 'same-origin' }),
};
assert.doesNotThrow(() => assertSameOrigin(sameOriginRequest));
const relativeSameOriginRequest = {
  method: 'POST',
  url: '/api/auth',
  headers: { host: 'wts-scout.example', 'x-forwarded-proto': 'https', origin: 'https://wts-scout.example', 'sec-fetch-site': 'same-origin' },
};
assert.doesNotThrow(() => assertSameOrigin(relativeSameOriginRequest), 'relative Vercel request URLs must pass same-origin validation');
const relativeCrossOriginRequest = {
  method: 'POST',
  url: '/api/auth',
  headers: { host: 'wts-scout.example', 'x-forwarded-proto': 'https', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
};
assert.throws(() => assertSameOrigin(relativeCrossOriginRequest), (error) => error?.status === 403, 'relative Vercel request URLs must still reject cross-origin requests');


const crossOriginRequest = {
  method: 'POST',
  url: 'https://wts-scout.example/api/auth',
  headers: new Headers({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }),
};
assert.throws(() => assertSameOrigin(crossOriginRequest), (error) => error?.status === 403);

assert.equal(authErrorStatus(Object.assign(new Error('forbidden'), { status: 403 })), 403);
assert.equal(authErrorStatus(new Error('unknown')), 500);

const authSource = await readFile(new URL('../api/_lib/auth.js', import.meta.url), 'utf8');
assert.match(authSource, /active_workspace_id/, 'sessions must store an active workspace');
assert.match(authSource, /wm\.workspace_id = s\.active_workspace_id/, 'authentication must authorize only the session workspace');
assert.doesNotMatch(authSource, /order by wm\.created_at asc/, 'authentication must not silently choose the oldest workspace');

const workspaceRoute = await readFile(new URL('../api/workspaces.js', import.meta.url), 'utf8');
assert.match(workspaceRoute, /workspace_members/, 'workspace listing and switching must verify membership');
assert.match(workspaceRoute, /update app_sessions/, 'workspace switching must update the authenticated session');

const authApi = await readFile(new URL('../api/auth.js', import.meta.url), 'utf8');
assert.equal((authApi.match(/createSession\(user\.id, workspace\.id\)/g) || []).length, 3, 'signup, signin and verified administrator recovery must bind sessions to their workspace');

const recoverySource = await readFile(new URL('../api/auth.js', import.meta.url), 'utf8');
assert.ok(recoverySource.includes('process.env.WTS_Resend_API'), 'administrator recovery must use the configured WTS Resend key');
assert.ok(recoverySource.includes('wts_admin_recovery'), 'recovery codes must be stored server-side');
assert.ok(recoverySource.includes('expires_at > now()'), 'recovery codes must expire');
assert.ok(recoverySource.includes('attempts < 5'), 'recovery codes must have a bounded attempt count');
assert.ok(recoverySource.includes("publicRoles = new Set(['scout', 'player', 'club', 'academy'])"), 'public signup must never grant admin');
assert.ok(recoverySource.includes('consumed_at = now()'), 'recovery codes must be one-time use');
assert.ok(authApi.includes('function validatedEmail(value)'), 'invalid signup and recovery email addresses must return a 400 validation error');
assert.ok(authApi.includes("body.password.length < 8 || body.password.length > 128"), 'signup must validate password length before hashing and return 400 instead of 500');
assert.ok(authApi.includes('with new_user as ('), 'signup must create user, workspace and owner membership in one atomic SQL statement');
assert.ok(authApi.includes('new_membership as ('), 'signup must not leave a user without its owner workspace membership if provisioning fails');
assert.ok(authApi.includes("error?.code === '23505'"), 'concurrent duplicate signups must return 409 instead of 500');
assert.ok(recoverySource.includes("role = 'admin'"), 'only verified recovery may promote the allowlisted account');
const clientSource = await readFile(new URL('../src/main.jsx', import.meta.url), 'utf8');
assert.ok(clientSource.includes('Forgot password / admin access?'), 'sign-in must expose administrator recovery');
assert.ok(clientSource.includes('Verify code and recover access'), 'recovery UI must submit the one-time code');
const playersSource = await readFile(new URL('../api/players.js', import.meta.url), 'utf8');
assert.ok(playersSource.includes("new URL(request.url, 'http://localhost')"), 'players API must accept relative Vercel request URLs');
const relativeRequestUrl = new URL('/api/players?position=CM', 'http://localhost');
assert.equal(relativeRequestUrl.searchParams.get('position'), 'CM', 'relative request URL query parameters must remain readable');
const playersPrivacySource = await readFile(new URL('../api/players.js', import.meta.url), 'utf8');
assert.doesNotMatch(playersPrivacySource, /select\s+\*\s+from\s+player_profiles/i, 'player API must not expose internal storage fields through SELECT *');
assert.doesNotMatch(playersPrivacySource, /returning\s+\*/i, 'player creation must not return internal database columns');
assert.match(playersPrivacySource, /case when avatar_url is not null then 'private' else null end as avatar_url/, 'player API must expose only a photo-presence marker, never the private Blob pathname');
const reportsSource = await readFile(new URL('../api/reports.js', import.meta.url), 'utf8');
const notesSource = await readFile(new URL('../api/notes.js', import.meta.url), 'utf8');
assert.ok(reportsSource.includes("new URL(request.url, 'http://localhost')"), 'reports API must accept relative Vercel request URLs');
assert.ok(notesSource.includes("new URL(request.url, 'http://localhost')"), 'notes API must accept relative Vercel request URLs');
for (const path of ['/api/reports?playerId=123e4567-e89b-12d3-a456-426614174000', '/api/notes?playerId=123e4567-e89b-12d3-a456-426614174000']) {
  const parsed = new URL(path, 'http://localhost');
  assert.ok(parsed.searchParams.get('playerId'), 'relative report and note query parameters must remain readable');
}



const tenantScopedRoutes = [
  ['api/players.js', 'workspace_id = ${workspaceId}', 'player reads and writes must be workspace-scoped'],
  ['api/notes.js', 'workspace_id = ${workspaceId}', 'note reads and writes must be workspace-scoped'],
  ['api/reports.js', 'workspace_id = ${workspaceId}', 'report reads and writes must be workspace-scoped'],
  ['api/watchlist.js', 'workspace_id = ${workspaceId}', 'watchlist reads and writes must be workspace-scoped'],
  ['api/media.js', 'workspace_id = ${workspaceId}', 'private media must be workspace-scoped'],
  ['api/scout.js', 'workspace_id = ${auth.workspace.id}', 'AI scouting must load players only from the active workspace'],
];
for (const [path, markerText, message] of tenantScopedRoutes) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes('requireAuth'), `${path} must authenticate every request`);
  assert.ok(route.includes('assertSameOrigin'), `${path} must protect state-changing requests from cross-origin calls`);
  assert.ok(route.includes(markerText), message);
}
for (const path of ['api/players.js', 'api/notes.js', 'api/reports.js', 'api/watchlist.js']) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes("typeof body !== 'object' || Array.isArray(body)"), `${path} must reject null, array and primitive request bodies with 400 instead of throwing a server error`);
}
for (const path of ['api/auth.js', 'api/players.js', 'api/notes.js', 'api/reports.js', 'api/watchlist.js', 'api/workspaces.js', 'api/media.js', 'api/scout.js']) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes("error?.name === 'SyntaxError'"), `${path} must convert malformed JSON into a 400 client error`);
  assert.ok(route.includes("A valid JSON body is required."), `${path} must return a clear malformed JSON message`);
}
for (const path of ['api/players.js', 'api/notes.js', 'api/reports.js', 'api/watchlist.js', 'api/workspaces.js']) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes('if (status < 500)'), `${path} must return expected authentication denials without logging them as server failures`);
}
for (const path of ['api/media.js', 'api/scout.js']) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes('if (status >= 500)'), `${path} must log server failures but not expected authentication denials`);
}
const aiRouteSource = await readFile(new URL('../api/scout.js', import.meta.url), 'utf8');
assert.ok(aiRouteSource.includes('MAX_AI_REPORTS_PER_HOUR = 20'), 'AI scouting must have a per-user hourly request limit');
assert.ok(aiRouteSource.includes('wts_ai_rate_limits'), 'AI rate limits must persist across serverless instances');
assert.ok(aiRouteSource.includes("interval '1 hour'"), 'AI rate limit windows must reset after one hour');
assert.ok(aiRouteSource.includes("response.setHeader('Retry-After'"), 'AI rate limiting must tell clients when to retry');
const playerRouteSource = await readFile(new URL('../api/players.js', import.meta.url), 'utf8');
assert.ok(playerRouteSource.includes('const auth = await requireAuth(request);'), 'viewer members must be allowed to read player profiles');
assert.ok(playerRouteSource.includes("if (!canWrite) return json({ error: 'You do not have permission to create player profiles.' }, 403);"), 'viewer members must not create player profiles');
assert.ok(playerRouteSource.includes('${p.bio ?? null}, null)'), 'player creation must not accept arbitrary avatar URLs; photos must use the authenticated private media endpoint');
const mediaRouteSource = await readFile(new URL('../api/media.js', import.meta.url), 'utf8');
assert.ok(mediaRouteSource.includes('const auth = await requireAuth(request);'), 'viewer members must be allowed to read player photos');
assert.ok(mediaRouteSource.includes("if (!canWrite) return json({ error: 'You do not have permission to upload player photos.' }, 403);"), 'viewer members must not upload player photos');
assert.ok(mediaRouteSource.includes("if (!canWrite) return json({ error: 'You do not have permission to remove player photos.' }, 403);"), 'viewer members must not remove player photos');
assert.ok(mediaRouteSource.includes("access: 'private'"), 'player photos must be stored in private Blob storage');
assert.ok(mediaRouteSource.includes('MAX_IMAGE_BYTES = 2 * 1024 * 1024'), 'player photo uploads must enforce the documented size limit');
assert.ok(mediaRouteSource.includes('validImage(bytes, contentType)'), 'player photo uploads must validate image file signatures');
assert.ok(mediaRouteSource.includes('Could not clean up an uncommitted player photo from Blob storage.'), 'failed player photo database updates must attempt to remove the newly uploaded private Blob');
assert.ok(mediaRouteSource.includes('Player photo reference was cleared, but Blob cleanup failed.'), 'photo removal must not report failure after the database reference has already been cleared');
assert.ok(mediaRouteSource.includes('get(player.avatar_url, { access: ' + "'private'" + ' })'), 'private player photos must be served through authenticated Blob reads');
assert.ok(mediaRouteSource.includes('where id = ${playerId}::uuid and workspace_id = ${workspaceId}'), 'media reads and writes must verify player ownership in the active workspace');
const workspaceRouteSource = await readFile(new URL('../api/workspaces.js', import.meta.url), 'utf8');
assert.ok(workspaceRouteSource.includes('where wm.user_id = ${auth.user.id}::uuid and wm.workspace_id = ${workspaceId}'), 'workspace switching must verify that the authenticated user is a member');
assert.ok(workspaceRouteSource.includes('assertSameOrigin(request)'), 'workspace switching must enforce same-origin requests');
assert.ok(workspaceRouteSource.includes('where s.token_hash = ${tokenHash}'), 'workspace switching must update only the authenticated session');

const canonicalUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
for (const value of ['123e4567-e89b-12d3-a456-426614174000', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE']) {
  assert.equal(canonicalUuid.test(value), true, 'canonical UUIDs must be accepted');
}
for (const value of ['123e4567e89b12d3a456426614174000', 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', '123e4567-e89b-12d3-a456-42661417400']) {
  assert.equal(canonicalUuid.test(value), false, 'malformed UUIDs must be rejected before PostgreSQL casts');
}
for (const path of ['api/scout.js', 'api/reports.js', 'api/media.js', 'api/watchlist.js', 'api/notes.js']) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'), `${path} must validate canonical UUID structure`);
  assert.ok(!route.includes('/^[0-9a-fA-F-]{36}$/'), `${path} must not accept arbitrary 36-character identifiers`);
}

console.log('WTS Scout auth, workspace isolation and administrator recovery checks passed.');

for (const [path, fields] of [
  ['api/reports.js', 'id, player_id, title, content, fit_score, created_at'],
  ['api/notes.js', 'id, player_id, note, stage, created_at'],
]) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.doesNotMatch(route, /select\s+\*\s+from\s+scouting_(?:reports|notes)/i, `${path} must not expose internal workspace columns via SELECT * `);
  assert.doesNotMatch(route, /returning\s+\*/i, `${path} must not return every database column after inserts`);
  assert.ok(route.includes(fields), `${path} must return only the public scouting fields`);
}
const watchlistPrivacySource = await readFile(new URL('../api/watchlist.js', import.meta.url), 'utf8');
assert.doesNotMatch(watchlistPrivacySource, /returning\s+\*/i, 'watchlist mutations must not return internal workspace columns');
assert.ok(watchlistPrivacySource.includes('returning player_id'), 'watchlist mutations should return only the player identifier');

const playerValidationSource = await readFile(new URL('../api/players.js', import.meta.url), 'utf8');
for (const fragment of [
  "p.age < 6 || p.age > 50",
  "p[field] > 2147483647",
  "p.fit_score > 100",
  "const textLimits =",
  "const positions = new Set(",
  "p.preferred_foot && !['Right', 'Left', 'Both'].includes(p.preferred_foot)",
  "p.strengths !== undefined && (!Array.isArray(p.strengths)",
  "p.bio !== undefined && p.bio !== null && (typeof p.bio !== 'string'",
  "q.length > 200",
]) {
  assert.ok(playerValidationSource.includes(fragment), `Player API must enforce input validation: ${fragment}`);
}
for (const path of ['api/notes.js', 'api/reports.js', 'api/watchlist.js']) {
  const route = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.ok(route.includes("typeof playerId !== 'string'"), `${path} must reject non-string player identifiers before UUID validation`);
}
const aiValidationSource = await readFile(new URL('../api/scout.js', import.meta.url), 'utf8');
assert.ok(aiValidationSource.includes("typeof body.player.id !== 'string'"), 'AI scouting must reject non-string player identifiers');
assert.ok(aiValidationSource.includes("body.brief.length > MAX_BRIEF_LENGTH"), 'AI scouting must reject oversized briefs rather than silently truncate them');
