import { runInfraChatPipeline } from '../../server/infraOrchestrator';
import { resolveServerAgePolicy } from '../../server/agePolicy';
import { extractBearerToken, verifyFirebaseBearerToken } from '../../server/firebaseAdmin';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { redactSecrets } from '../../server/safetyEngine';
import { Memory } from '../../src/services/memoryEngine';

const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/html',
  'text/css',
  'text/javascript',
  'application/json',
  'application/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

export default async (req: Request): Promise<Response> => {
  const corsHeaders = buildCorsHeaders(req.headers.get('origin'), 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
  }

  const authHeader = req.headers.get('authorization');
  const idToken = extractBearerToken(authHeader) || undefined;
  const authUser = await verifyFirebaseBearerToken(authHeader);
  if (!authUser || !authUser.uid) {
    return Response.json({ error: 'Unauthorized: Valid authentication required.' }, { status: 401, headers: corsHeaders });
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON request body' }, { status: 400, headers: corsHeaders });
  }

  const messageText = typeof body.message === 'string' ? body.message : '';
  if (messageText.length > 50_000) {
    return Response.json({ error: 'Message exceeds maximum permitted length.' }, { status: 400, headers: corsHeaders });
  }

  const attList = Array.isArray(body.attachments) ? body.attachments : [];
  if (attList.length > 8) {
    return Response.json({ error: 'Too many attachments in a single turn (max 8).' }, { status: 400, headers: corsHeaders });
  }
  for (const att of attList) {
    const mime = typeof att?.mimeType === 'string' ? att.mimeType.toLowerCase().split(';')[0].trim() : '';
    if (mime && !mime.startsWith('text/') && !ALLOWED_ATTACHMENT_MIMES.has(mime)) {
      return Response.json({ error: `Unsupported attachment MIME type: ${mime}` }, { status: 400, headers: corsHeaders });
    }
    const rawDataLen =
      (typeof att?.data === 'string' ? att.data.length : 0) +
      (typeof att?.content === 'string' ? att.content.length : 0);
    if (rawDataLen > 14_000_000) {
      return Response.json({ error: 'Single attachment exceeds 10MB decoded size limit.' }, { status: 413, headers: corsHeaders });
    }
  }

  if (!messageText.trim() && attList.length === 0) {
    return Response.json(
      { type: 'error', code: 'EMPTY_MESSAGE', error: 'Please enter a message before sending.' },
      { status: 400, headers: corsHeaders }
    );
  }

  const agePolicy = await resolveServerAgePolicy({
    uid: authUser.uid,
    email: authUser.email,
    emailVerified: authUser.emailVerified,
    customAttributes: authUser.customAttributes,
  });

  if (agePolicy.blocked) {
    return Response.json(
      {
        type: 'error',
        code: 'AGE_ELIGIBILITY_BLOCKED',
        error: 'Account activation is unavailable due to age eligibility requirements.',
      },
      { status: 403, headers: corsHeaders }
    );
  }

  const sanitizedHistory = Array.isArray(body.previousMessages)
    ? body.previousMessages
        .slice(-40)
        .filter((m: any) => m && typeof m.content === 'string')
        .map((m: any) => ({
          role: m.role === 'assistant' || m.role === 'model' ? ('assistant' as const) : ('user' as const),
          content: m.content.slice(0, 25_000),
        }))
    : [];

  const sanitizedMemories: Memory[] = Array.isArray(body.memories) ? body.memories.slice(0, 100) : [];
  const sanitizedUserData = {
    name: typeof body.userData?.name === 'string' ? body.userData.name.slice(0, 80) : undefined,
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: any) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };

      try {
        await runInfraChatPipeline({
          uid: authUser.uid,
          email: authUser.emailVerified ? authUser.email : '',
          emailVerified: authUser.emailVerified,
          isAnonymous: authUser.isAnonymous,
          idToken,
          requestId: typeof body.requestId === 'string' ? body.requestId.slice(0, 128) : undefined,
          isTeen: agePolicy.teenSafetyMode,
          message: messageText,
          history: sanitizedHistory,
          attachments: attList,
          memories: sanitizedMemories,
          customSystemInstructions: typeof body.customSystemInstructions === 'string' ? body.customSystemInstructions.slice(0, 4000) : '',
          userData: sanitizedUserData,
          chatId: typeof body.chatId === 'string' ? body.chatId.slice(0, 128) : undefined,
          modelType: body.modelType,
          providerPreference: body.providerPreference || body.personalization?.provider,
          allowFallback: body.allowFallback ?? body.personalization?.allowFallback,
          composerMode: body.composerMode,
          fastAnswers: Boolean(body.fastAnswers),
          webSearchEnabled: body.webSearchEnabled !== false,
          librarySearchEnabled: body.librarySearchEnabled !== false,
          personalization: body.personalization || {},
          pluginPermissions: body.pluginPermissions || {},
          emit: send,
        });
      } catch (err: any) {
        const errCode = err?.code || 'PROVIDER_UNAVAILABLE';
        const safeMsg =
          errCode === 'NO_AI_PROVIDER_CONFIGURED' || errCode === 'AGE_ELIGIBILITY_BLOCKED' || errCode === 'CREDITS_EXHAUSTED'
            ? redactSecrets(err?.message || '')
            : 'INFRA is temporarily busy. Your message is safe, and you can try again shortly.';
        send({
          type: 'error',
          code: errCode,
          canRetry: errCode !== 'CREDITS_EXHAUSTED' && err?.canRetry !== false,
          message: safeMsg,
        });
      } finally {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    },
  });
};
