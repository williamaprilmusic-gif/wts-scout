import { db, json, methodNotAllowed, serverError } from './_lib/db.js';
import { requireAuth, assertSameOrigin } from './_lib/auth.js';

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

export default async function handler(request, response) {
  try {
    const auth = await requireAuth(request);
    const sql = db();

    if (request.method === 'GET') {
      const rows = await sql`
        select w.id, w.name, wm.role, (w.id = ${auth.workspace.id}) as active
        from workspace_members wm
        join workspaces w on w.id = wm.workspace_id
        where wm.user_id = ${auth.user.id}::uuid
        order by wm.created_at asc
      `;
      return response?.status ? response.status(200).json({ workspaces: rows }) : json({ workspaces: rows });
    }

    if (request.method !== 'POST') return methodNotAllowed('GET or POST');
    assertSameOrigin(request);
    const body = await bodyOf(request);
    const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId.trim() : '';
    if (!workspaceId || workspaceId.length > 128) return json({ error: 'A valid workspaceId is required.' }, 400);

    const [membership] = await sql`
      select w.id, w.name, wm.role
      from workspace_members wm
      join workspaces w on w.id = wm.workspace_id
      where wm.user_id = ${auth.user.id}::uuid and wm.workspace_id = ${workspaceId}
      limit 1
    `;
    if (!membership) return json({ error: 'Workspace access denied.' }, 403);

    const tokenCookie = request.headers?.get?.('cookie') || request.headers?.cookie || '';
    const token = tokenCookie.split(';').map(part => part.trim()).find(part => part.startsWith('wts_session='))?.slice('wts_session='.length);
    if (!token) return json({ error: 'Authentication required.' }, 401);
    const { createHash } = await import('node:crypto');
    const tokenHash = createHash('sha256').update(decodeURIComponent(token)).digest('hex');
    const updated = await sql`
      update app_sessions s
      set active_workspace_id = ${membership.id}
      where s.token_hash = ${tokenHash}
        and s.user_id = ${auth.user.id}::uuid
        and s.expires_at > now()
      returning s.id
    `;
    if (!updated.length) return json({ error: 'Session expired. Please sign in again.' }, 401);

    const payload = { workspace: { id: membership.id, name: membership.name, role: membership.role } };
    return response?.status ? response.status(200).json(payload) : json(payload);
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500;
    if (status < 500) {
      const payload = { error: status === 401 ? 'Authentication required.' : (error.message || 'Request rejected.') };
      return response?.status ? response.status(status).json(payload) : json(payload, status);
    }
    const result = serverError(error);
    if (response?.status) return response.status(500).json({ error: 'Internal server error.' });
    return result;
  }
}
