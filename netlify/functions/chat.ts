import { runInfraChatPipeline } from '../../server/infraOrchestrator';
import { infraCore } from '../../server/infraCore';
import { resolveServerAgePolicy } from '../../server/agePolicy';
import { extractBearerToken, verifyFirebaseBearerTokenDetailed } from '../../server/firebaseAdmin';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { redactSecrets } from '../../server/safetyEngine';
import { INFRA_FRIENDLY_BUSY_MESSAGE } from '../../server/aiProviders';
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

  try {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (req.method !== 'POST') {
      return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
    }

    const authHeader = req.headers.get('authorization');
    const idToken = extractBearerToken(authHeader) || undefined;
    const authResult = await verifyFirebaseBearerTokenDetailed(authHeader);
    const authUser = authResult.user;
    if (!authUser || !authUser.uid) {
      return Response.json(
        {
          error: 'Unauthorized: Valid authentication required.',
          code: authResult.errorCode === 'auth/id-token-expired' ? 'TOKEN_EXPIRED' : 'AUTH_REQUIRED',
        },
        { status: 401, headers: corsHeaders }
      );
    }

    if (authUser.isAnonymous) {
      return Response.json(
        {
          error: 'Anonymous or guest sessions are disabled. Please sign in with Google or Email/Password.',
          code: 'GUEST_FORBIDDEN',
        },
        { status: 403, headers: corsHeaders }
      );
    }

    if (authUser.signInProvider === 'password' && authUser.emailVerified !== true) {
      return Response.json(
        {
          error: 'Email verification required. Verify your email address to access INFRA features.',
          code: 'EMAIL_VERIFICATION_REQUIRED',
        },
        { status: 403, headers: corsHeaders }
      );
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
    const rawLoc = body.userData?.location && typeof body.userData.location === 'object' ? body.userData.location : undefined;
    const sanitizedUserData = {
      name: typeof body.userData?.name === 'string' ? body.userData.name.slice(0, 80) : undefined,
      location: rawLoc
        ? {
            city: typeof rawLoc.city === 'string' ? rawLoc.city.slice(0, 80) : undefined,
            region: typeof rawLoc.region === 'string' ? rawLoc.region.slice(0, 80) : undefined,
            country: typeof rawLoc.country === 'string' ? rawLoc.country.slice(0, 80) : undefined,
            timezone: typeof rawLoc.timezone === 'string' ? rawLoc.timezone.slice(0, 64) : undefined,
            latitude: typeof rawLoc.latitude === 'number' && Number.isFinite(rawLoc.latitude) ? rawLoc.latitude : undefined,
            longitude: typeof rawLoc.longitude === 'number' && Number.isFinite(rawLoc.longitude) ? rawLoc.longitude : undefined,
          }
        : undefined,
    };

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let closed = false;
        const safeEnqueue = (line: string) => {
          if (closed || req.signal?.aborted) return;
          try {
            controller.enqueue(encoder.encode(line));
          } catch {
            closed = true;
          }
        };
        const send = (obj: any) => {
          safeEnqueue(`data: ${JSON.stringify(obj)}\n\n`);
        };

        // Flush SSE stream immediately so Netlify edge sees instant TTFB and never aborts waiting for first byte
        safeEnqueue(': connected\n\n');
        send({ type: 'status', status: { icon: 'brain', text: 'Connecting to INFRA...' } });
        const keepAliveTimer = setInterval(() => {
          safeEnqueue(': keepalive\n\n');
        }, 7500);

        try {
          await infraCore.executeRequest(
            {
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
              customSystemInstructions:
                typeof body.customSystemInstructions === 'string' ? body.customSystemInstructions.slice(0, 4000) : '',
              userData: sanitizedUserData,
              chatId: typeof body.chatId === 'string' ? body.chatId.slice(0, 128) : undefined,
              modelType: body.modelType,
              botId: typeof body.botId === 'string' ? body.botId.slice(0, 64) : undefined,
              customBot: body.customBot && typeof body.customBot === 'object' ? body.customBot : undefined,
              thinkHarder: Boolean(body.thinkHarder),
              providerPreference: body.providerPreference || body.personalization?.provider,
              allowFallback: body.allowFallback ?? body.personalization?.allowFallback,
              composerMode: body.composerMode,
              fastAnswers: Boolean(body.fastAnswers),
              webSearchEnabled: body.webSearchEnabled !== false,
              librarySearchEnabled: body.librarySearchEnabled !== false,
              personalization: body.personalization || {},
              pluginPermissions: body.pluginPermissions || {},
              abortSignal: req.signal,
              emit: send,
            },
            runInfraChatPipeline
          );
        } catch (err: any) {
          if (req.signal?.aborted || err?.code === 'MODEL_ABORTED') {
            send({ type: 'aborted' });
          } else {
            const errCode = err?.code || 'PROVIDER_UNAVAILABLE';
            const rawErrMsg = redactSecrets(err?.message || String(err));
            const internalReason = err?.internalReason ? redactSecrets(String(err.internalReason)) : '';
            const attemptedProviders = Array.isArray(err?.attemptedProviders) ? err.attemptedProviders : [];
            console.error(
              JSON.stringify({
                event: 'netlify.chat.error',
                code: errCode,
                message: rawErrMsg,
                internalReason,
                attemptedProviders,
              })
            );
            const safeMsg =
              errCode === 'PROVIDER_OVERLOADED'
                ? INFRA_FRIENDLY_BUSY_MESSAGE
                : rawErrMsg || INFRA_FRIENDLY_BUSY_MESSAGE;
            send({
              type: 'error',
              code: errCode,
              canRetry: errCode !== 'CREDITS_EXHAUSTED' && err?.canRetry !== false,
              message: safeMsg,
            });
          }
        } finally {
          clearInterval(keepAliveTimer);
          safeEnqueue('data: [DONE]\n\n');
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // Stream already closed by client abort
            }
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (outerErr: any) {
    console.error('[Netlify Chat] Fatal handler error:', redactSecrets(String(outerErr?.stack || outerErr)));
    return Response.json(
      {
        type: 'error',
        code: outerErr?.code || 'CHAT_HANDLER_ERROR',
        error: redactSecrets(outerErr?.message || 'Chat service initialization failed.'),
      },
      { status: 500, headers: corsHeaders }
    );
  }
};
