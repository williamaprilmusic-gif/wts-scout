import { createHash, randomInt } from 'node:crypto';
import { db, json, methodNotAllowed, serverError } from './_lib/db.js';
import { authErrorStatus, clearSessionCookie, createSession, destroySession, hashPassword, normalizeEmail, requireAuth, sessionCookie, verifyPassword, assertSameOrigin } from './_lib/auth.js';

const publicRoles = new Set(['scout', 'player', 'club', 'academy']);

async function bodyOf(request) {
  if (request.body && typeof request.body === 'object') return request.body;
  try {
    return await request.json();
  } catch (error) {
    if (error?.name === 'SyntaxError') {
      throw Object.assign(new Error('A valid JSON body is required.'), { status: 400 });
    }
    throw error;
  }
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

let rateLimitTableReady;

function requestIp(request) {
  const candidate = request?.ip || request?.headers?.['x-real-ip'] || request?.headers?.get?.('x-real-ip');
  const ip = typeof candidate === 'string' ? candidate.trim().slice(0, 80) : '';
  return ip || 'unknown';
}

async function enforceAuthRateLimit(sql, request, action, email) {
  if (!rateLimitTableReady) {
    rateLimitTableReady = sql`create table if not exists wts_auth_rate_limits (
      bucket text primary key,
      window_started_at timestamptz not null,
      request_count integer not null,
      updated_at timestamptz not null default now()
    )`.catch((error) => {
      rateLimitTableReady = null;
      throw error;
    });
  }
  await rateLimitTableReady;
  const policies = {
    signin: { limit: 10, window: 15 },
    signup: { limit: 5, window: 60 },
    'admin-recovery-request': { limit: 3, window: 60 },
    'admin-recovery-complete': { limit: 5, window: 15 },
  };
  const policy = policies[action];
  if (!policy) return;
  const bucket = digest(`${action}:${requestIp(request)}:${email}`);
  const [row] = await sql`
    insert into wts_auth_rate_limits (bucket, window_started_at, request_count, updated_at)
    values (${bucket}, now(), 1, now())
    on conflict (bucket) do update set
      window_started_at = case
        when wts_auth_rate_limits.window_started_at <= now() - (${policy.window} * interval '1 minute') then now()
        else wts_auth_rate_limits.window_started_at end,
      request_count = case
        when wts_auth_rate_limits.window_started_at <= now() - (${policy.window} * interval '1 minute') then 1
        else wts_auth_rate_limits.request_count + 1 end,
      updated_at = now()
    returning request_count
  `;
  if (row.request_count > policy.limit) {
    throw Object.assign(new Error('Too many attempts. Please wait before trying again.'), {
      status: 429,
      retryAfter: policy.window * 60,
    });
  }
}

function validatedEmail(value) {
  try {
    return normalizeEmail(value);
  } catch {
    throw Object.assign(new Error('A valid email address is required.'), { status: 400 });
  }
}

async function ensureRecoveryTable(sql) {
  await sql`create table if not exists wts_admin_recovery (
    email text primary key,
    code_hash text not null,
    expires_at timestamptz not null,
    created_at timestamptz not null default now(),
    attempts integer not null default 0,
    consumed_at timestamptz
  )`;
}

async function sendAdminCode(email, code) {
  const apiKey = process.env.WTS_Resend_API || process.env.RESEND_API_KEY;
  if (!apiKey) throw Object.assign(new Error('Email delivery is not configured. Add the Resend API key in Vercel.'), { status: 503 });
  const from = process.env.WTS_RESEND_FROM || 'WTS Scout <onboarding@resend.dev>';
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [email],
      subject: 'Your WTS Scout administrator verification code',
      text: `Your WTS Scout verification code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
      html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#17231c"><h2>WTS Scout administrator verification</h2><p>Use this one-time code to recover administrator access:</p><p style="font-size:30px;font-weight:700;letter-spacing:8px">${code}</p><p>This code expires in 10 minutes. If you did not request it, ignore this email.</p></div>`,
    }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.error('Resend delivery failed:', response.status, detail.slice(0, 500));
    throw Object.assign(new Error('Could not send the verification email. Check the Resend sender configuration.'), { status: 502 });
  }
}

async function requestAdminRecovery(sql, email) {
  const adminEmail = normalizeEmail(process.env.WTS_ADMIN_EMAIL || '');
  if (email !== adminEmail) return { message: 'If the address is authorised, a verification code will be sent.' };
  await ensureRecoveryTable(sql);
  const [recent] = await sql`select created_at from wts_admin_recovery where email = ${email} limit 1`;
  if (recent && Date.now() - new Date(recent.created_at).getTime() < 60_000) {
    return { message: 'If the address is authorised, a verification code will be sent.' };
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await sendAdminCode(email, code);
  await sql`
    insert into wts_admin_recovery (email, code_hash, expires_at, created_at, attempts, consumed_at)
    values (${email}, ${digest(code)}, now() + interval '10 minutes', now(), 0, null)
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      created_at = excluded.created_at,
      attempts = 0,
      consumed_at = null
  `;
  return { message: 'If the address is authorised, a verification code will be sent.' };
}

async function completeAdminRecovery(sql, email, code, password, name) {
  const adminEmail = normalizeEmail(process.env.WTS_ADMIN_EMAIL || '');
  if (email !== adminEmail) return { error: 'The verification code is invalid or expired.', status: 400 };
  const [row] = await sql`
    select code_hash, expires_at, attempts, consumed_at
    from wts_admin_recovery where email = ${email} limit 1
  `;
  if (!row || row.consumed_at || new Date(row.expires_at).getTime() <= Date.now() || row.attempts >= 5) {
    return { error: 'The verification code is invalid or expired.', status: 400 };
  }
  if (digest(code) !== row.code_hash) {
    await sql`update wts_admin_recovery set attempts = attempts + 1 where email = ${email}`;
    return { error: 'The verification code is invalid or expired.', status: 400 };
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) return { error: 'Password must be between 8 and 128 characters.', status: 400 };
  const passwordHash = await hashPassword(password);
  const [consumed] = await sql`
    update wts_admin_recovery set consumed_at = now()
    where email = ${email} and code_hash = ${digest(code)}
      and consumed_at is null and expires_at > now() and attempts < 5
    returning email
  `;
  if (!consumed) return { error: 'The verification code is invalid or expired.', status: 400 };

  const fullName = typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= 120 ? name.trim() : 'WTS Scout Administrator';
  let [user] = await sql`select id, email, full_name from app_users where lower(email) = ${email} limit 1`;
  if (user) {
    [user] = await sql`
      update app_users set role = 'admin', password_hash = ${passwordHash}, updated_at = now()
      where id = ${user.id}::uuid returning id, email, full_name
    `;
  } else {
    [user] = await sql`
      insert into app_users (email, full_name, role, password_hash)
      values (${email}, ${fullName}, 'admin', ${passwordHash})
      returning id, email, full_name
    `;
  }
  let [workspace] = await sql`
    select w.id, w.name from workspace_members wm
    join workspaces w on w.id = wm.workspace_id
    where wm.user_id = ${user.id}::uuid
    order by wm.created_at asc limit 1
  `;
  if (!workspace) {
    [workspace] = await sql`
      insert into workspaces (name, owner_user_id)
      values ('WTS Scout Administrator Workspace', ${user.id}::uuid)
      returning id, name
    `;
    await sql`insert into workspace_members (workspace_id, user_id, role)
      values (${workspace.id}, ${user.id}::uuid, 'owner') on conflict do nothing`;
  } else {
    await sql`update workspace_members set role = 'owner'
      where workspace_id = ${workspace.id} and user_id = ${user.id}::uuid`;
    await sql`update workspaces set owner_user_id = ${user.id}::uuid
      where id = ${workspace.id}`;
  }
  await sql`delete from app_sessions where user_id = ${user.id}::uuid`;
  const token = await createSession(user.id, workspace.id);
  return { session: {
    user: { id: user.id, email: user.email, full_name: user.full_name, role: 'admin' },
    workspace: { id: workspace.id, name: workspace.name, role: 'owner' },
  }, cookie: sessionCookie(token) };
}

function send(response, status, payload, cookie) {
  if (response?.status) {
    response.setHeader('Cache-Control', 'no-store, private');
    if (cookie) response.setHeader('Set-Cookie', cookie);
    return response.status(status).json(payload);
  }
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store, private' };
  if (cookie) headers['Set-Cookie'] = cookie;
  return new Response(JSON.stringify(payload), { status, headers });
}

export default async function handler(request, response) {
  try {
    if (request.method === 'GET') {
      try {
        const session = await requireAuth(request);
        return send(response, 200, { session: { user: session.user, workspace: session.workspace } });
      } catch (error) {
        const status = authErrorStatus(error);
        if (status === 401) return send(response, 200, { session: null });
        throw error;
      }
    }

    if (request.method !== 'POST') return methodNotAllowed('GET or POST');
    assertSameOrigin(request);
    const body = await bodyOf(request);
    const action = String(body?.action || '').toLowerCase();
    const sql = db();

    if (['signin', 'signup', 'admin-recovery-request', 'admin-recovery-complete'].includes(action)) {
      const rateEmail = validatedEmail(body.email);
      await enforceAuthRateLimit(sql, request, action, rateEmail);
    }

    if (action === 'admin-recovery-request') {
      const email = validatedEmail(body.email);
      const result = await requestAdminRecovery(sql, email);
      return send(response, 200, result);
    }

    if (action === 'admin-recovery-complete') {
      const email = validatedEmail(body.email);
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) return send(response, 400, { error: 'Enter the six-digit verification code.' });
      if (typeof body.password !== 'string') return send(response, 400, { error: 'Password must be between 8 and 128 characters.' });
      const result = await completeAdminRecovery(sql, email, body.code, body.password, body.name);
      if (result.error) return send(response, result.status, { error: result.error });
      return send(response, 200, { session: result.session }, result.cookie);
    }

    if (action === 'signup') {
      const email = validatedEmail(body.email);
      if (typeof body.name !== 'string' || body.name.trim().length < 2 || body.name.trim().length > 120) {
        return send(response, 400, { error: 'Full name must be between 2 and 120 characters.' });
      }
      if (!publicRoles.has(body.role)) return send(response, 400, { error: 'Select a valid account type.' });
      if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
        return send(response, 400, { error: 'Password must be between 8 and 128 characters.' });
      }

      const passwordHash = await hashPassword(body.password);
      const existing = await sql`select id from app_users where lower(email) = ${email} limit 1`;
      if (existing.length) return send(response, 409, { error: 'An account with that email already exists.' });

      const workspaceName = `${body.name.trim()}'s Scout Workspace`;
      // Provision the user, workspace and owner membership in one PostgreSQL
      // statement. If any insert fails, PostgreSQL rolls the whole statement back.
      let provisioned;
      try {
        [provisioned] = await sql`
          with new_user as (
            insert into app_users (email, full_name, role, password_hash)
            values (${email}, ${body.name.trim()}, ${body.role}, ${passwordHash})
            returning id, email, full_name, role
          ),
          new_workspace as (
            insert into workspaces (name, owner_user_id)
            select ${workspaceName}, id from new_user
            returning id, name, owner_user_id
          ),
          new_membership as (
            insert into workspace_members (workspace_id, user_id, role)
            select new_workspace.id, new_user.id, 'owner'
            from new_user cross join new_workspace
            returning workspace_id, user_id, role
          )
          select new_user.id, new_user.email, new_user.full_name, new_user.role,
                 new_workspace.id as workspace_id, new_workspace.name as workspace_name,
                 new_membership.role as membership_role
          from new_user
          join new_workspace on new_workspace.owner_user_id = new_user.id
          join new_membership on new_membership.user_id = new_user.id
            and new_membership.workspace_id = new_workspace.id
        `;
      } catch (error) {
        // Concurrent signups can pass the pre-check together; preserve the
        // normal conflict response instead of exposing a database error.
        if (error?.code === '23505') return send(response, 409, { error: 'An account with that email already exists.' });
        throw error;
      }
      if (!provisioned) throw new Error('Account workspace could not be created.');
      const user = { id: provisioned.id, email: provisioned.email, full_name: provisioned.full_name, role: provisioned.role };
      const workspace = { id: provisioned.workspace_id, name: provisioned.workspace_name };
      const token = await createSession(user.id, workspace.id);
      return send(response, 201, {
        session: {
          user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role },
          workspace: { id: workspace.id, name: workspace.name, role: 'owner' },
        },
      }, sessionCookie(token));
    }

    if (action === 'signin') {
      const email = validatedEmail(body.email);
      if (typeof body.password !== 'string') return send(response, 400, { error: 'Password is required.' });
      const [user] = await sql`
        select id, email, full_name, role, password_hash
        from app_users
        where lower(email) = ${email}
        limit 1
      `;
      if (!user || !(await verifyPassword(body.password, user.password_hash))) {
        return send(response, 401, { error: 'Invalid email or password.' });
      }
      const [workspace] = await sql`
        select w.id, w.name, wm.role
        from workspace_members wm
        join workspaces w on w.id = wm.workspace_id
        where wm.user_id = ${user.id}::uuid
        order by wm.created_at asc
        limit 1
      `;
      if (!workspace) return send(response, 403, { error: 'Your account has no active workspace.' });
      const token = await createSession(user.id, workspace.id);
      return send(response, 200, {
        session: {
          user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role },
          workspace: { id: workspace.id, name: workspace.name, role: workspace.role },
        },
      }, sessionCookie(token));
    }

    if (action === 'signout') {
      await destroySession(request);
      return send(response, 200, { ok: true }, clearSessionCookie());
    }

    return send(response, 400, { error: 'Supported actions are signup, signin, signout and administrator recovery.' });
  } catch (error) {
    const status = authErrorStatus(error);
    if (status >= 400 && status < 600 && status !== 500) {
      if (status === 429 && error?.retryAfter) response?.setHeader?.('Retry-After', String(error.retryAfter));
      return send(response, status, { error: error instanceof Error ? error.message : 'Authentication failed.' });
    }
    if (response?.status) return response.status(500).json({ error: 'Authentication service error.' });
    return serverError(error);
  }
}
