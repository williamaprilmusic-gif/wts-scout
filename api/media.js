import { del, get } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { Readable } from 'node:stream';
import { db, json, methodNotAllowed } from './_lib/db.js';
import { requireAuth, assertSameOrigin } from './_lib/auth.js';

const ALLOWED_TYPES = [
  'image/jpeg', 'image/png', 'image/webp',
  'video/mp4', 'video/webm', 'video/quicktime',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
];
const MAX_FILE_SIZE = 100 * 1024 * 1024;
const WRITERS = ['owner', 'scout', 'analyst'];

function safeName(value) {
  return String(value || 'file')
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120) || 'file';
}

function parseClientPayload(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

async function handleBlobRequest(request, response) {
  const body = request.body && typeof request.body === 'object'
    ? request.body
    : await request.json();

  const result = await handleUpload({
    body,
    request,
    onBeforeGenerateToken: async (pathname, clientPayload) => {
      assertSameOrigin(request);
      const auth = await requireAuth(request, { workspaceRoles: WRITERS });
      const workspaceId = auth.workspace.id;
      const payload = parseClientPayload(clientPayload);
      const playerId = payload.playerId || null;
      const category = payload.category;

      if (!['image', 'video', 'document'].includes(category)) {
        throw Object.assign(new Error('Choose a valid media category.'), { status: 400 });
      }
      if (playerId) {
        if (!/^[0-9a-fA-F-]{36}$/.test(playerId)) {
          throw Object.assign(new Error('Invalid player selection.'), { status: 400 });
        }
        const sql = db();
        const [player] = await sql`select id from player_profiles where id = ${playerId}::uuid and workspace_id = ${workspaceId} limit 1`;
        if (!player) throw Object.assign(new Error('Player is not in your workspace.'), { status: 404 });
      }

      const prefix = `workspaces/${workspaceId}/`;
      if (typeof pathname !== 'string' || !pathname.startsWith(prefix) || pathname.includes('..')) {
        throw Object.assign(new Error('Invalid upload destination.'), { status: 403 });
      }

      const expectedPath = `${prefix}${playerId ? `players/${playerId}` : 'general'}/`;
      if (!pathname.startsWith(expectedPath)) {
        throw Object.assign(new Error('Upload destination does not match the selected player.'), { status: 403 });
      }

      const tokenPayload = JSON.stringify({
        workspaceId,
        playerId,
        uploadedBy: auth.user.id,
        category,
        filename: safeName(payload.filename),
        description: typeof payload.description === 'string' ? payload.description.slice(0, 500) : '',
      });

      return {
        allowedContentTypes: ALLOWED_TYPES,
        maximumSizeInBytes: MAX_FILE_SIZE,
        addRandomSuffix: true,
        tokenPayload,
      };
    },
    onUploadCompleted: async ({ blob, tokenPayload }) => {
      const payload = parseClientPayload(tokenPayload);
      if (!payload.workspaceId || !payload.uploadedBy || !blob?.pathname || !blob?.url) {
        throw new Error('Upload metadata is incomplete.');
      }
      const expectedPrefix = `workspaces/${payload.workspaceId}/`;
      if (!blob.pathname.startsWith(expectedPrefix) || blob.pathname.includes('..')) {
        throw new Error('Uploaded file path failed workspace validation.');
      }
      const actualCategory = String(blob.contentType || '').startsWith('image/') ? 'image' : String(blob.contentType || '').startsWith('video/') ? 'video' : 'document';
      if (actualCategory !== payload.category || !ALLOWED_TYPES.includes(blob.contentType)) {
        await del(blob.pathname);
        throw new Error('Uploaded file type does not match the selected media category.');
      }
      const sql = db();
      await sql`
        insert into media_assets
          (workspace_id, player_id, uploaded_by, category, pathname, blob_url, filename, content_type, size_bytes, description)
        values
          (${payload.workspaceId}, ${payload.playerId || null}::uuid, ${payload.uploadedBy}::uuid,
           ${payload.category}, ${blob.pathname}, ${blob.url}, ${safeName(payload.filename || blob.pathname.split('/').pop())},
           ${blob.contentType || 'application/octet-stream'}, ${Number(blob.size) || 0}, ${payload.description || ''})
        on conflict (pathname) do nothing
      `;
    },
  });

  return response?.status ? response.status(200).json(result) : json(result);
}

export default async function handler(request, response) {
  try {
    if (request.method === 'POST') {
      return await handleBlobRequest(request, response);
    }

    const auth = await requireAuth(request);
    const workspaceId = auth.workspace.id;
    const sql = db();
    const url = new URL(request.url);

    if (request.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) {
        if (!/^[0-9a-fA-F-]{36}$/.test(id)) return json({ error: 'Invalid media id.' }, 400);
        const [asset] = await sql`
          select id, pathname, filename, content_type, size_bytes
          from media_assets where id = ${id}::uuid and workspace_id = ${workspaceId} limit 1
        `;
        if (!asset) return json({ error: 'File not found.' }, 404);
        const blob = await get(asset.pathname, { access: 'private' });
        if (!blob || blob.statusCode !== 200) return json({ error: 'Stored file not found.' }, 404);
        const filename = safeName(asset.filename);
        const headers = {
          'Content-Type': asset.content_type || blob.blob.contentType || 'application/octet-stream',
          'Content-Disposition': `inline; filename="${filename}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        };
        if (response?.status) {
          response.status(200);
          for (const [key, value] of Object.entries(headers)) response.setHeader(key, value);
          Readable.fromWeb(blob.stream).pipe(response);
          return;
        }
        return new Response(blob.stream, { status: 200, headers });
      }

      const playerId = url.searchParams.get('playerId');
      if (playerId && !/^[0-9a-fA-F-]{36}$/.test(playerId)) return json({ error: 'Invalid playerId.' }, 400);
      const rows = playerId
        ? await sql`select id, player_id, category, filename, content_type, size_bytes, description, created_at from media_assets where workspace_id = ${workspaceId} and player_id = ${playerId}::uuid order by created_at desc`
        : await sql`select id, player_id, category, filename, content_type, size_bytes, description, created_at from media_assets where workspace_id = ${workspaceId} order by created_at desc`;
      return response?.status ? response.status(200).json(rows) : json(rows);
    }

    if (request.method === 'DELETE') {
      assertSameOrigin(request);
      if (!WRITERS.includes(auth.workspace.role)) return json({ error: 'You do not have permission to delete files.' }, 403);
      const id = url.searchParams.get('id');
      if (!id || !/^[0-9a-fA-F-]{36}$/.test(id)) return json({ error: 'A valid media id is required.' }, 400);
      const [asset] = await sql`select id, pathname from media_assets where id = ${id}::uuid and workspace_id = ${workspaceId} limit 1`;
      if (!asset) return json({ error: 'File not found.' }, 404);
      await del(asset.pathname);
      await sql`delete from media_assets where id = ${id}::uuid and workspace_id = ${workspaceId}`;
      return json({ success: true });
    }

    return methodNotAllowed('GET, POST or DELETE');
  } catch (error) {
    console.error(error);
    const status = Number.isInteger(error?.status) ? error.status : 500;
    const payload = { error: status === 500 ? 'Media request failed.' : error.message };
    return response?.status ? response.status(status).json(payload) : json(payload, status);
  }
}
