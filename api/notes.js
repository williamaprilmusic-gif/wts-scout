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
      const url = new URL(request.url, 'http://localhost');
      const playerId = url.searchParams.get('playerId');
      if (!playerId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId)) return json({ error: 'A valid playerId is required.' }, 400);
      const rows = await sql`
        select id, player_id, note, stage, created_at from scouting_notes
        where workspace_id = ${workspaceId} and player_id = ${playerId}::uuid
        order by created_at desc
      `;
      return response?.status ? response.status(200).json(rows) : json(rows);
    }

    if (request.method === 'POST') {
      if (!['owner', 'scout', 'analyst'].includes(auth.workspace.role)) {
        return json({ error: 'You do not have permission to create scouting notes.' }, 403);
      }
      const body = await bodyOf(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'A valid JSON object is required.' }, 400);
      const playerId = body.playerId || body.player_id;
      if (typeof playerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId) || typeof body.note !== 'string' || !body.note.trim()) return json({ error: 'A valid playerId and note are required.' }, 400);
      if (body.note.length > 10000) return json({ error: 'Scout note is too long.' }, 400);
      const allowedStages = new Set(['watching', 'shortlist', 'contacted', 'trial', 'signed', 'rejected']);
      if (body.stage !== undefined && !allowedStages.has(body.stage)) return json({ error: 'Invalid scouting stage.' }, 400);
      const [player] = await sql`select id from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
      if (!player) return json({ error: 'Player is not in your workspace.' }, 404);
      const [row] = await sql`
        insert into scouting_notes (workspace_id, player_id, note, stage)
        values (${workspaceId}, ${playerId}::uuid, ${body.note.trim()}, ${body.stage || 'watching'})
        returning id, player_id, note, stage, created_at
      `;
      return response?.status ? response.status(201).json(row) : json(row, 201);
    }

    return methodNotAllowed('GET or POST');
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
