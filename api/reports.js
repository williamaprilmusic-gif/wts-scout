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
      if (playerId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId)) return json({ error: 'A valid playerId is required.' }, 400);
      const rows = playerId
        ? await sql`select id, player_id, title, content, fit_score, created_at from scouting_reports where workspace_id = ${workspaceId} and player_id = ${playerId}::uuid order by created_at desc`
        : await sql`select id, player_id, title, content, fit_score, created_at from scouting_reports where workspace_id = ${workspaceId} order by created_at desc`;
      return response?.status ? response.status(200).json(rows) : json(rows);
    }

    if (request.method === 'POST') {
      if (!['owner', 'scout', 'analyst'].includes(auth.workspace.role)) {
        return json({ error: 'You do not have permission to create scouting reports.' }, 403);
      }
      const body = await bodyOf(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'A valid JSON object is required.' }, 400);
      const playerId = body.playerId || body.player_id;
      const report = body.report || body;
      if (typeof playerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId) || !report || typeof report !== 'object' || Array.isArray(report) || typeof report.title !== 'string' || !report.title.trim()) return json({ error: 'A valid playerId and report.title are required.' }, 400);
      if (report.title.length > 240) return json({ error: 'Report title is too long.' }, 400);
      const fitScore = report.fitScore ?? report.fit_score ?? null;
      if (fitScore !== null && (!Number.isInteger(fitScore) || fitScore < 0 || fitScore > 100)) return json({ error: 'fitScore must be between 0 and 100.' }, 400);
      if (JSON.stringify(report).length > 500000) return json({ error: 'Report payload is too large.' }, 400);
      const [player] = await sql`select id from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
      if (!player) return json({ error: 'Player is not in your workspace.' }, 404);
      const [row] = await sql`
        insert into scouting_reports (workspace_id, player_id, title, content, fit_score)
        values (${workspaceId}, ${playerId}::uuid, ${report.title}, ${JSON.stringify(report.content ?? report)}::jsonb, ${fitScore})
        returning id, player_id, title, content, fit_score, created_at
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
