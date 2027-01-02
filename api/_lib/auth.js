import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db.js';

const scrypt = promisify(scryptCallback);
const SESSION_COOKIE = 'wts_session';
const SESSION_DAYS = 30;
const PASSWORD_MAX = 128;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

function normalizeEmail(email) {
  if (typeof email !== 'string') throw new Error('A valid email address is required.');
  const normalized = email.trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(normalized) || normalized.length > 254) {
    throw new Error('A valid email address is required.');
  }
  return normalized;
}

function assertPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > PASSWORD_MAX) {
    throw new Error('Password must be between 8 and 128 characters.');
  }
}

export async function hashPassword(password) {
  assertPassword(password);
  const salt = randomBytes(16).toString('base64url');
  const key = await scrypt(password, salt, 64, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${Buffer.from(key).toString('base64url')}`;
}

export async function verifyPassword(password, encoded) {
  try {
    assertPassword(password);
    const [algorithm, n, r, p, salt, expected] = String(encoded || '').split('$');
    if (algorithm !== 'scrypt' || n !== String(SCRYPT_N) || r !== String(SCRYPT_R) || p !== String(SCRYPT_P) || !salt || !expected) return false;
    const key = await scrypt(password, salt, 64, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    const actual = Buffer.from(key);
    const wanted = Buffer.from(expected, 'base64url');
    return actual.length === wanted.length && timingSafeEqual(actual, wanted);
  } catch {
    return false;
  }
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function parseCookies(request) {
  const cookie = request.headers?.get?.('cookie') || request.headers?.cookie || '';
  const values = {};
  for (const part of cookie.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try { values[key] = decodeURIComponent(part.slice(index + 1).trim()); } catch { values[key] = ''; }
  }
  return values;
}

export function assertSameOrigin(request) {
  const header = (name) => request.headers?.get?.(name) ?? request.headers?.[name.toLowerCase()] ?? request.headers?.[name];
  const method = String(request.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return;
  if (header('sec-fetch-site') === 'cross-site') {
    throw Object.assign(new Error('Cross-site request rejected.'), { status: 403 });
  }
  const origin = header('origin');
  if (!origin) return;
  let requestOrigin;
  try {
    let parsedUrl;
    try {
      parsedUrl = new URL(request.url);
    } catch {
      const host = header('x-forwarded-host') || header('host');
      if (!host) throw new Error('Missing request host.');
      const forwardedProto = header('x-forwarded-proto');
      const protocol = String(forwardedProto || (process.env.VERCEL ? 'https' : 'http')).split(',')[0].trim();
      parsedUrl = new URL(request.url, `${protocol}://${host}`);
    }
    requestOrigin = parsedUrl.origin;
  } catch {
    throw Object.assign(new Error('Invalid request origin.'), { status: 403 });
  }
  if (origin !== requestOrigin) {
    throw Object.assign(new Error('Cross-origin request rejected.'), { status: 403 });
  }
}

function cookieString(token, maxAge) {
  const secure = process.env.VERCEL_ENV ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token ? encodeURIComponent(token) : ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, maxAge)}${secure}`;
}

export function clearSessionCookie() {
  return cookieString('', 0);
}

export function sessionCookie(token) {
  return cookieString(token, SESSION_DAYS * 24 * 60 * 60);
}

export async function createSession(userId, workspaceId) {
  if (typeof workspaceId !== 'string' || !workspaceId) throw new Error('An active workspace is required.');
  const sql = db();
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await sql`insert into app_sessions (user_id, active_workspace_id, token_hash, expires_at) select ${userId}::uuid, wm.workspace_id, ${tokenHash}, ${expiresAt}::timestamptz from workspace_members wm where wm.user_id = ${userId}::uuid and wm.workspace_id = ${workspaceId} limit 1`;
  const [created] = await sql`select id from app_sessions where token_hash = ${tokenHash} limit 1`;
  if (!created) throw Object.assign(new Error('The selected workspace is not accessible.'), { status: 403 });
  return token;
}

export async function destroySession(request) {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE];
  if (!token) return;
  const sql = db();
  await sql`delete from app_sessions where token_hash = ${hashToken(token)}`;
}

export async function requireAuth(request, { roles = [], workspaceRoles = [] } = {}) {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE];
  if (!token) throw Object.assign(new Error('Authentication required.'), { status: 401 });

  const tokenHash = hashToken(token);
  const sql = db();
  const [row] = await sql`
    select
      u.id as user_id,
      u.email,
      u.full_name,
      u.role as account_role,
      w.id as workspace_id,
      w.name as workspace_name,
      wm.role as workspace_role,
      s.expires_at
    from app_sessions s
    join app_users u on u.id = s.user_id
    join workspace_members wm on wm.user_id = s.user_id and wm.workspace_id = s.active_workspace_id
    join workspaces w on w.id = s.active_workspace_id
    where s.token_hash = ${tokenHash}
      and s.expires_at > now()
    limit 1
  `;

  if (!row) throw Object.assign(new Error('Your session has expired. Please sign in again.'), { status: 401 });

  const accountAllowed = !roles.length || roles.includes(row.account_role);
  const workspaceAllowed = !workspaceRoles.length || workspaceRoles.includes(row.workspace_role);
  const accessRestricted = roles.length || workspaceRoles.length;
  if (accessRestricted && !(accountAllowed && workspaceAllowed)) {
    throw Object.assign(new Error('You do not have permission to perform this action.'), { status: 403 });
  }

  // Avoid a database write on every authenticated API request. The session's
  // activity timestamp is refreshed at most once every five minutes.
  await sql`update app_sessions set last_seen_at = now()
    where token_hash = ${tokenHash}
      and last_seen_at < now() - interval '5 minutes'`;
  return {
    user: { id: row.user_id, email: row.email, full_name: row.full_name, role: row.account_role },
    workspace: { id: row.workspace_id, name: row.workspace_name, role: row.workspace_role },
  };
}

export function authErrorStatus(error) {
  return Number.isInteger(error?.status) ? error.status : 500;
}

export { normalizeEmail };
