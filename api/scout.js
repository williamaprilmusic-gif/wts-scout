import { db } from './_lib/db.js';
import { requireAuth, assertSameOrigin } from './_lib/auth.js';
import { getScoutingAI, scoutingReportSchema } from './_lib/ai.js';

const MAX_BRIEF_LENGTH = 4000;
const MAX_AI_REPORTS_PER_HOUR = 20;
let aiRateLimitTableReady;

async function enforceAiRateLimit(sql, userId) {
  if (!aiRateLimitTableReady) {
    aiRateLimitTableReady = sql`create table if not exists wts_ai_rate_limits (
      user_id uuid primary key,
      window_started_at timestamptz not null,
      request_count integer not null,
      updated_at timestamptz not null default now()
    )`.catch((error) => {
      aiRateLimitTableReady = null;
      throw error;
    });
  }
  await aiRateLimitTableReady;
  const [row] = await sql`
    insert into wts_ai_rate_limits (user_id, window_started_at, request_count, updated_at)
    values (${userId}::uuid, now(), 1, now())
    on conflict (user_id) do update set
      window_started_at = case
        when wts_ai_rate_limits.window_started_at <= now() - interval '1 hour' then now()
        else wts_ai_rate_limits.window_started_at end,
      request_count = case
        when wts_ai_rate_limits.window_started_at <= now() - interval '1 hour' then 1
        else wts_ai_rate_limits.request_count + 1 end,
      updated_at = now()
    returning request_count, window_started_at
  `;
  if (row.request_count > MAX_AI_REPORTS_PER_HOUR) {
    const retryAfter = Math.max(1, Math.ceil((new Date(row.window_started_at).getTime() + 60 * 60 * 1000 - Date.now()) / 1000));
    throw Object.assign(new Error('AI report limit reached. Please try again later.'), {
      status: 429,
      retryAfter,
    });
  }
}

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
  if (request.method !== 'POST') return response.status(405).json({ error: 'Method not allowed.' });

  try {
    const auth = await requireAuth(request, { workspaceRoles: ['owner', 'scout', 'analyst'] });
    assertSameOrigin(request);

    const body = await bodyOf(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return response.status(400).json({ error: 'A valid JSON object is required.' });
    }
    if (!body.player || typeof body.player !== 'object' || Array.isArray(body.player) || typeof body.player.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.player.id)) {
      return response.status(400).json({ error: 'A valid saved player profile is required.' });
    }

    if (body.brief !== undefined && (typeof body.brief !== 'string' || body.brief.length > MAX_BRIEF_LENGTH)) {
      return response.status(400).json({ error: `brief must be a string no longer than ${MAX_BRIEF_LENGTH} characters.` });
    }
    const brief = typeof body.brief === 'string' && body.brief.trim()
      ? body.brief.trim()
      : 'General professional scouting assessment.';

    const sql = db();
    const [player] = await sql`select full_name, age, position, secondary_position, preferred_foot, nationality, city, current_club, league, status, minutes, goals, assists, strengths, bio from player_profiles where id = ${body.player.id}::uuid and workspace_id = ${auth.workspace.id} limit 1`;
    if (!player) return response.status(404).json({ error: 'Player is not in your workspace.' });

    await enforceAiRateLimit(sql, auth.user.id);

    const system = `You are WTS Scout, an evidence-led football scouting assistant. Never invent statistics, observations or player history. Separate supplied facts from scouting interpretation. Produce concise professional recruitment intelligence. For minors, avoid sensitive personal information and do not make claims about medical, psychological, contractual or family matters unless explicitly supplied. The fitScore is an internal screening aid only, not a prediction of career outcome.`;
    const prompt = `Create a structured scouting report. Recruitment brief: ${brief}\n\nPlayer data:\n${JSON.stringify(player, null, 2)}`;

    const ai = getScoutingAI();
    const output = scoutingReportSchema.parse(await ai.generateStructured({ prompt, system }));

    return response.status(200).json({
      provider: ai.provider,
      model: ai.model,
      report: output,
    });
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 502;
    if (status >= 500) console.error('WTS AI scouting error', error);
    if (status === 429 && error?.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
    return response.status(status).json({
      error: status === 400 ? (error.message || 'Invalid request.') :
        status === 401 ? 'Authentication required.' :
        status === 403 ? error.message :
        status === 429 ? (error.message || 'AI rate limit reached. Please try again later.') :
        status === 503 ? 'WTS Scout AI is not configured.' :
        status === 504 ? 'The AI scouting request timed out. Please try again.' :
        'The WTS AI scouting service could not generate a report.',
    });
  }
}
