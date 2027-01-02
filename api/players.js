import { db, json, methodNotAllowed, serverError } from './_lib/db.js';
import { requireAuth, assertSameOrigin } from './_lib/auth.js';

async function bodyOf(request) {
  if (request.body && typeof request.body === 'object') return Promise.resolve(request.body);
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
    const canWrite = ['owner', 'scout', 'analyst'].includes(auth.workspace.role);
    const sql = db();

    if (request.method === 'GET') {
      const url = new URL(request.url, 'http://localhost');
      const q = (url.searchParams.get('q') || '').trim();
      const position = (url.searchParams.get('position') || '').trim();
      const rows = q || position
        ? await sql`
            select id, full_name, age, position, secondary_position, preferred_foot, nationality, city, current_club, league, status, fit_score, minutes, goals, assists, strengths, bio, case when avatar_url is not null then 'private' else null end as avatar_url, created_at, updated_at from player_profiles
            where workspace_id = ${workspaceId}
              and (${q} = '' or to_tsvector('simple', coalesce(full_name,'') || ' ' || coalesce(position,'') || ' ' || coalesce(nationality,'') || ' ' || coalesce(current_club,'')) @@ plainto_tsquery('simple', ${q}))
              and (${position} = '' or position = ${position})
            order by created_at desc
          `
        : await sql`select id, full_name, age, position, secondary_position, preferred_foot, nationality, city, current_club, league, status, fit_score, minutes, goals, assists, strengths, bio, case when avatar_url is not null then 'private' else null end as avatar_url, created_at, updated_at from player_profiles where workspace_id = ${workspaceId} order by created_at desc`;
      return response?.status ? response.status(200).json(rows) : json(rows);
    }

    if (request.method === 'POST') {
      if (!canWrite) return json({ error: 'You do not have permission to create player profiles.' }, 403);
      const body = await bodyOf(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'A valid JSON object is required.' }, 400);
      const p = body.player || body;
      if (!p || typeof p !== 'object' || Array.isArray(p)) return json({ error: 'Invalid player payload.' }, 400);
      if (typeof p.full_name !== 'string' || p.full_name.trim().length < 2 || p.full_name.trim().length > 160) {
        return json({ error: 'full_name must be between 2 and 160 characters.' }, 400);
      }
      const numeric = ['age', 'fit_score', 'minutes', 'goals', 'assists'];
      for (const field of numeric) {
        if (p[field] !== undefined && p[field] !== null && (!Number.isInteger(p[field]) || p[field] < 0)) {
          return json({ error: `${field} must be a non-negative integer.` }, 400);
        }
      }
      if (p.age !== undefined && p.age !== null && p.age > 100) return json({ error: 'age is out of range.' }, 400);
      if (p.fit_score !== undefined && p.fit_score !== null && p.fit_score > 100) return json({ error: 'fit_score must be between 0 and 100.' }, 400);
      if (Array.isArray(p.strengths) && p.strengths.length > 20) return json({ error: 'Too many strengths.' }, 400);
      if (p.bio !== undefined && p.bio !== null && (typeof p.bio !== 'string' || p.bio.length > 20000)) return json({ error: 'bio is too long.' }, 400);
      const [row] = await sql`
        insert into player_profiles
        (workspace_id, full_name, age, position, secondary_position, preferred_foot, nationality, city, current_club, league, status, fit_score, minutes, goals, assists, strengths, bio, avatar_url)
        values
        (${workspaceId}, ${p.full_name.trim()}, ${p.age ?? null}, ${p.position ?? null}, ${p.secondary_position ?? null}, ${p.preferred_foot ?? null}, ${p.nationality ?? null}, ${p.city ?? null}, ${p.current_club ?? null}, ${p.league ?? null}, ${p.status ?? 'Emerging'}, ${p.fit_score ?? null}, ${p.minutes ?? 0}, ${p.goals ?? 0}, ${p.assists ?? 0}, ${Array.isArray(p.strengths) ? p.strengths : []}, ${p.bio ?? null}, null)
        returning id, full_name, age, position, secondary_position, preferred_foot, nationality, city, current_club, league, status, fit_score, minutes, goals, assists, strengths, bio, case when avatar_url is not null then 'private' else null end as avatar_url, created_at, updated_at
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
