import { verifyFirebaseBearerToken } from '../../server/firebaseAdmin';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { extractMemoryCandidatesFromText, isSensitive, isTransientQuery } from '../../src/services/memoryEngine';

export default async (req: Request): Promise<Response> => {
  const corsHeaders = buildCorsHeaders(req.headers.get('origin'), 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
  }

  const authUser = await verifyFirebaseBearerToken(req.headers.get('authorization'));
  if (!authUser || !authUser.uid) {
    return Response.json(
      { error: 'Unauthorized: Invalid or missing token' },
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
};
