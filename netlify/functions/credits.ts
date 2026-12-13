import { applyAuthorizedTopupTransaction, getAuthoritativeCreditStatus } from '../../server/creditStore';
import { extractBearerToken, verifyFirebaseBearerTokenDetailed } from '../../server/firebaseAdmin';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { redactSecrets } from '../../server/safetyEngine';

export default async (req: Request): Promise<Response> => {
  const corsHeaders = buildCorsHeaders(req.headers.get('origin'), 'GET, POST, OPTIONS');

  try {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const authHeader = req.headers.get('authorization');
    const idToken = extractBearerToken(authHeader) || undefined;
    const authRes = await verifyFirebaseBearerTokenDetailed(authHeader);
    const authUser = authRes.user;
    if (!authUser || !authUser.uid) {
      return Response.json(
        {
          error: 'Unauthorized: Valid authentication required.',
          code: authRes.errorCode === 'auth/id-token-expired' ? 'TOKEN_EXPIRED' : 'AUTH_REQUIRED',
        },
        { status: 401, headers: corsHeaders }
      );
    }

    const url = new URL(req.url);

    if (req.method === 'GET') {
      const status = await getAuthoritativeCreditStatus(
        authUser.uid,
        authUser.emailVerified ? authUser.email : undefined,
        idToken,
        authUser.isAnonymous
      );
      return Response.json(
        {
          credits: status.credits,
          creditsAllocated: status.creditsAllocated,
          refillAt: status.creditsRefillAt,
          creditsRefillAt: status.creditsRefillAt,
          refillInMs: status.refillInMs,
          exhausted: status.exhausted,
          countdownHHMMSS: status.countdownHHMMSS,
          tier: authUser.isAnonymous ? 'guest' : undefined,
        },
        { headers: corsHeaders }
      );
    }

    if (req.method === 'POST' && url.pathname.endsWith('/topup')) {
      if (authUser.isAnonymous) {
        return Response.json(
          { success: false, code: 'GUEST_FORBIDDEN', error: 'Guest sessions cannot claim credit topups.' },
          { status: 403, headers: corsHeaders }
        );
      }
      const body: any = await req.json().catch(() => ({}));
      const result = await applyAuthorizedTopupTransaction({
        uid: authUser.uid,
        email: authUser.email,
        emailVerified: authUser.emailVerified,
        idToken,
        amount: Number(body?.amount) || 50,
      });
      if (!result.ok) {
        const failedResult = result as { ok: false; code: string; status: number; message: string };
        return Response.json(
          { success: false, code: failedResult.code, error: failedResult.message, message: failedResult.message },
          { status: failedResult.status, headers: corsHeaders }
        );
      }
      return Response.json(
        {
          success: true,
          credits: result.credits,
          added: result.added,
          refillAt: result.refillAt,
        },
        { headers: corsHeaders }
      );
    }

    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
  } catch (err: any) {
    console.error('[Netlify Credits] Error:', redactSecrets(String(err?.stack || err)));
    return Response.json(
      { error: redactSecrets(err?.message || 'Credits service error'), code: err?.code || 'CREDITS_ERROR' },
      { status: 500, headers: corsHeaders }
    );
  }
};
