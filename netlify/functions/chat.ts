import { runInfraChatPipeline } from '../../server/infraOrchestrator';
import { resolveServerAgePolicy } from '../../server/agePolicy';
import firebaseConfig from '../../firebase-applet-config.json';

async function verifyBearerToken(authHeader?: string | null) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return null;
  try {
    const apiKey = firebaseConfig.apiKey || '';
    if (!apiKey) return null;
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ idToken }),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const u = data?.users?.[0];
    return u ? { uid: u.localId, email: u.email, customAttributes: u.customAttributes } : null;
  } catch {
    return null;
  }
}

export default async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON request body' }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: any) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      };

      try {
        const authHeader = req.headers.get('authorization');
        const idToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
        const authUser = await verifyBearerToken(authHeader);
        const guestHeader = req.headers.get('x-guest-id') || '';
        const uid = authUser?.uid || (guestHeader ? `guest_${guestHeader.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)}` : 'anonymous');
        const agePolicy = await resolveServerAgePolicy(authUser);

        if (agePolicy.blocked) {
          send({ type: 'error', code: 'AGE_ELIGIBILITY_BLOCKED', canRetry: false, message: 'Account activation is unavailable due to age eligibility requirements.' });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          return;
        }

        const messageText = typeof body.message === 'string' ? body.message : '';
        const attList = Array.isArray(body.attachments) ? body.attachments : [];
        if (!messageText.trim() && attList.length === 0) {
          send({ type: 'error', code: 'EMPTY_MESSAGE', canRetry: false, message: 'Please enter a message before sending.' });
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          return;
        }

        await runInfraChatPipeline({
          uid,
          email: authUser?.email,
          idToken,
          requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
          isTeen: agePolicy.teenSafetyMode,
          message: messageText,
          history: Array.isArray(body.previousMessages) ? body.previousMessages : [],
          attachments: attList,
          memories: Array.isArray(body.memories) ? body.memories : [],
          customSystemInstructions: typeof body.customSystemInstructions === 'string' ? body.customSystemInstructions : '',
          userData: body.userData,
          chatId: body.chatId,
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
            ? err?.message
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
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
    },
  });
};
