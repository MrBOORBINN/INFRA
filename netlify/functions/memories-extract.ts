import { verifyFirebaseBearerTokenDetailed } from '../../server/firebaseAdmin';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { redactSecrets } from '../../server/safetyEngine';
import { extractMemoryCandidatesFromText, isSensitive, isTransientQuery } from '../../src/services/memoryEngine';

export default async (req: Request): Promise<Response> => {
  const corsHeaders = buildCorsHeaders(req.headers.get('origin'), 'POST, OPTIONS');

  try {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (req.method !== 'POST') {
      return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
    }

    const authRes = await verifyFirebaseBearerTokenDetailed(req.headers.get('authorization'));
    const authUser = authRes.user;
    if (!authUser || !authUser.uid) {
      return Response.json(
        {
          error: 'Unauthorized: Invalid or missing token',
          code: authRes.errorCode === 'auth/id-token-expired' ? 'TOKEN_EXPIRED' : 'AUTH_REQUIRED',
        },
        { status: 401, headers: corsHeaders }
      );
    }
    if (authUser.isAnonymous) {
      return Response.json({ extracted: [] }, { headers: corsHeaders });
    }

    const body: any = await req.json().catch(() => ({}));
    const { userText, assistantResponse } = body || {};
    if (!userText || typeof userText !== 'string' || isTransientQuery(userText) || isSensitive(userText)) {
      return Response.json({ extracted: [] }, { headers: corsHeaders });
    }

    const extracted = extractMemoryCandidatesFromText(
      userText.slice(0, 20000),
      typeof assistantResponse === 'string' ? assistantResponse.slice(0, 20000) : undefined
    );
    return Response.json({ extracted }, { headers: corsHeaders });
  } catch (err: any) {
    console.error('[Netlify MemoriesExtract] Error:', redactSecrets(String(err?.stack || err)));
    return Response.json({ extracted: [] }, { status: 200, headers: corsHeaders });
  }
};
