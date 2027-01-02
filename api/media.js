import { randomUUID } from 'node:crypto';
import { del, get, put } from '@vercel/blob';
import { db, json, methodNotAllowed, serverError } from './_lib/db.js';
import { requireAuth, assertSameOrigin } from './_lib/auth.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MIME_EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function validImage(bytes, contentType) {
  if (contentType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (contentType === 'image/webp') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  return false;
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
  try {
    const auth = await requireAuth(request);
    const workspaceId = auth.workspace.id;
    const canWrite = ['owner', 'scout', 'analyst'].includes(auth.workspace.role);
    const sql = db();

    if (request.method === 'GET') {
      const url = new URL(request.url, 'http://localhost');
      const playerId = url.searchParams.get('playerId');
      if (!playerId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId)) return json({ error: 'A valid playerId is required.' }, 400);
      const [player] = await sql`select avatar_url from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
      if (!player) return json({ error: 'Player not found.' }, 404);
      if (!player.avatar_url) return json({ error: 'No player photo is available.' }, 404);
      const blob = await get(player.avatar_url, { access: 'private' });
      if (!blob?.stream) return json({ error: 'Player photo not found.' }, 404);
      const headers = {
        'Content-Type': blob.blob.contentType || 'application/octet-stream',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      };
      if (response?.status) {
        response.setHeader('Content-Type', headers['Content-Type']);
        response.setHeader('Cache-Control', headers['Cache-Control']);
        response.setHeader('X-Content-Type-Options', headers['X-Content-Type-Options']);
        const bytes = Buffer.from(await new Response(blob.stream).arrayBuffer());
        return response.status(200).send(bytes);
      }
      return new Response(blob.stream, { status: 200, headers });
    }

    if (request.method === 'POST') {
      if (!canWrite) return json({ error: 'You do not have permission to upload player photos.' }, 403);
      assertSameOrigin(request);
      const body = await bodyOf(request);
      const playerId = body?.playerId;
      const contentType = body?.contentType;
      const data = body?.data;
      if (typeof playerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId)) return json({ error: 'A valid playerId is required.' }, 400);
      if (!MIME_EXTENSIONS.has(contentType)) return json({ error: 'Only JPEG, PNG and WebP player photos are supported.' }, 400);
      if (typeof data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) return json({ error: 'A valid base64 image is required.' }, 400);
      if (data.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8) return json({ error: 'Player photos must be 2 MB or smaller.' }, 413);
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || !validImage(bytes, contentType)) return json({ error: 'The image is invalid or exceeds the 2 MB limit.' }, 400);

      const [player] = await sql`select id, avatar_url from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
      if (!player) return json({ error: 'Player is not in your workspace.' }, 404);

      const pathname = `players/${workspaceId}/${playerId}/avatar-${randomUUID()}.${MIME_EXTENSIONS.get(contentType)}`;
      const blob = await put(pathname, bytes, { access: 'private', contentType, addRandomSuffix: false });
      try {
        await sql`update player_profiles set avatar_url = ${blob.pathname} where id = ${playerId}::uuid and workspace_id = ${workspaceId}`;
      } catch (error) {
        try { await del(blob.pathname, { access: 'private' }); }
        catch (cleanupError) { console.error('Could not clean up an uncommitted player photo from Blob storage.', cleanupError); }
        throw error;
      }
      if (player.avatar_url && player.avatar_url !== blob.pathname) {
        try { await del(player.avatar_url, { access: 'private' }); }
        catch (error) { console.warn('Could not remove replaced player photo from Blob storage.', error); }
      }
      const result = { ok: true, avatarUrl: `/api/media?playerId=${playerId}` };
      return response?.status ? response.status(200).json(result) : json(result);
    }

    if (request.method === 'DELETE') {
      if (!canWrite) return json({ error: 'You do not have permission to remove player photos.' }, 403);
      assertSameOrigin(request);
      const body = await bodyOf(request);
      const playerId = body?.playerId;
      if (typeof playerId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(playerId)) return json({ error: 'A valid playerId is required.' }, 400);
      const [player] = await sql`select id, avatar_url from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
      if (!player) return json({ error: 'Player is not in your workspace.' }, 404);
      await sql`update player_profiles set avatar_url = null where id = ${playerId}::uuid and workspace_id = ${workspaceId}`;
      if (player.avatar_url) {
        try { await del(player.avatar_url, { access: 'private' }); }
        catch (error) { console.warn('Player photo reference was cleared, but Blob cleanup failed.', error); }
      }
      return response?.status ? response.status(200).json({ ok: true }) : json({ ok: true });
    }

    return methodNotAllowed('GET, POST or DELETE');
  } catch (error) {
    const status = error?.status || 500;
    if (status >= 500) console.error('WTS Scout media error', error);
    const message = status === 401 ? 'Authentication required.' :
      status === 403 ? error.message :
      status === 503 ? 'Private media storage is not configured.' :
      'Could not process player media.';
    if (response?.status) return response.status(status).json({ error: message });
    return Response.json({ error: message }, { status });
  }
}
