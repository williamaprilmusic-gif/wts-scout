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
    assertSameOrigin(request);
    const workspaceId = auth.workspace.id;
    const sql = db();

    if (request.method === 'GET') {
      const rows = await sql`select player_id from watchlists where workspace_id = ${workspaceId} order by created_at desc`;
      return response?.status ? response.status(200).json(rows.map(row => row.player_id)) : json(rows.map(row => row.player_id));
    }

    if (!['POST', 'DELETE'].includes(request.method)) return methodNotAllowed('GET, POST or DELETE');
    if (!['owner', 'scout', 'analyst'].includes(auth.workspace.role)) {
      return response?.status ? response.status(403).json({ error: 'You do not have permission to modify this watchlist.' }) : json({ error: 'You do not have permission to modify this watchlist.' }, 403);
    }
    const body = await bodyOf(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'A valid JSON object is required.' }, 400);
    const playerId = body.playerId || body.player_id;
    if (typeof playerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId)) return json({ error: 'A valid playerId is required.' }, 400);

    const [ownedPlayer] = await sql`select id from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
    if (!ownedPlayer) return json({ error: 'Player is not in your workspace.' }, 404);

    if (request.method === 'POST') {
      const [row] = await sql`
        insert into watchlists (workspace_id, player_id)
        values (${workspaceId}, ${playerId}::uuid)
        on conflict (workspace_id, player_id) do update set player_id = excluded.player_id
        returning player_id
      `;
      return response?.status ? response.status(201).json(row) : json(row, 201);
    }

    await sql`delete from watchlists where workspace_id = ${workspaceId} and player_id = ${playerId}::uuid`;
    return response?.status ? response.status(200).json({ ok: true }) : json({ ok: true });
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
