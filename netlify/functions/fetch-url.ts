import { verifyFirebaseBearerTokenDetailed } from '../../server/firebaseAdmin';
import { buildCorsHeaders } from '../../server/httpSecurity';
import { redactSecrets } from '../../server/safetyEngine';
import { fetchSafeWebPage } from '../../server/webResearch';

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
          error: 'Unauthorized: Valid authentication required.',
          code: authRes.errorCode === 'auth/id-token-expired' ? 'TOKEN_EXPIRED' : 'AUTH_REQUIRED',
        },
        { status: 401, headers: corsHeaders }
      );
    }

    const body: any = await req.json().catch(() => ({}));
    const url = body?.url;
    if (!url || typeof url !== 'string' || url.length > 2048) {
      return Response.json({ error: 'Valid URL is required.' }, { status: 400, headers: corsHeaders });
    }

    const fetched = await fetchSafeWebPage(url, 6000);
    if (!fetched.ok) {
      const status = /private|blocked|protocol|port|robots/i.test(fetched.error || '') ? 403 : 400;
      return Response.json(
        { error: redactSecrets(fetched.error || 'Failed to retrieve webpage.') },
        { status, headers: corsHeaders }
      );
    }

    return Response.json(
      {
        url: fetched.finalUrl || fetched.url,
        title: fetched.title,
        description: fetched.description,
        content: fetched.content,
      },
      { headers: corsHeaders }
    );
  } catch (err: any) {
    console.error('[Netlify FetchUrl] Error:', redactSecrets(String(err?.stack || err)));
    return Response.json(
      { error: redactSecrets(err?.message || 'URL fetch error') },
      { status: 500, headers: corsHeaders }
    );
  }
};
