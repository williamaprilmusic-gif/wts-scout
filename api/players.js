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
      if (q.length > 200) return json({ error: 'Search query is too long.' }, 400);
      if (position && !['GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LW', 'RW', 'ST'].includes(position)) return json({ error: 'Invalid position filter.' }, 400);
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
        if (p[field] !== undefined && p[field] !== null && (!Number.isInteger(p[field]) || p[field] < 0 || p[field] > 2147483647)) {
          return json({ error: `${field} must be a non-negative integer.` }, 400);
        }
      }
      if (p.age !== undefined && p.age !== null && (p.age < 6 || p.age > 50)) return json({ error: 'age must be between 6 and 50.' }, 400);
      if (p.fit_score !== undefined && p.fit_score !== null && p.fit_score > 100) return json({ error: 'fit_score must be between 0 and 100.' }, 400);
      const textLimits = { position: 12, secondary_position: 12, preferred_foot: 16, nationality: 100, city: 120, current_club: 160, league: 120, status: 40 };
      for (const [field, maxLength] of Object.entries(textLimits)) {
        const value = p[field];
        if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > maxLength)) {
          return json({ error: `${field} must be a string no longer than ${maxLength} characters.` }, 400);
        }
      }
      const positions = new Set(['GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LW', 'RW', 'ST']);
      for (const field of ['position', 'secondary_position']) {
        if (p[field] && !positions.has(p[field])) return json({ error: `Invalid ${field} value.` }, 400);
      }
      if (p.preferred_foot && !['Right', 'Left', 'Both'].includes(p.preferred_foot)) return json({ error: 'preferred_foot must be Right, Left or Both.' }, 400);
      if (p.strengths !== undefined && (!Array.isArray(p.strengths) || p.strengths.length > 20 || p.strengths.some(item => typeof item !== 'string' || !item.trim() || item.length > 60))) {
        return json({ error: 'strengths must contain up to 20 non-empty strings of at most 60 characters.' }, 400);
      }
      if (p.bio !== undefined && p.bio !== null && (typeof p.bio !== 'string' || p.bio.length > 20000)) return json({ error: 'bio must be a string no longer than 20000 characters.' }, 400);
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
