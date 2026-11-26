import firebaseConfig from '../../firebase-applet-config.json';
import { extractMemoryCandidatesFromText, isSensitive, isTransientQuery } from '../../src/services/memoryEngine';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return Response.json({ error: 'Unauthorized: Invalid or missing token' }, { status: 401 });
  }

  try {
    const apiKey = firebaseConfig.apiKey || '';
    if (!apiKey) {
      return Response.json({ error: 'Unauthorized: Invalid or missing token' }, { status: 401 });
    }
    const verifyRes = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ idToken: authHeader.slice(7).trim() }),
    });
    if (!verifyRes.ok) {
      return Response.json({ error: 'Unauthorized: Invalid or missing token' }, { status: 401 });
    }
  } catch {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body: any = await req.json().catch(() => ({}));
  const { userText, assistantResponse } = body;
  if (!userText || typeof userText !== 'string' || isTransientQuery(userText) || isSensitive(userText)) {
    return Response.json({ extracted: [] });
  }

  const extracted = extractMemoryCandidatesFromText(userText, assistantResponse);
  return Response.json({ extracted });
};
