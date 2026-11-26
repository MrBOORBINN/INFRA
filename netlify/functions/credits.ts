import firebaseConfig from '../../firebase-applet-config.json';
import { applyAuthorizedTopupTransaction, getAuthoritativeCreditStatus } from '../../server/creditStore';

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
    return u ? { uid: u.localId as string, email: u.email as string | undefined, idToken } : null;
  } catch {
    return null;
  }
}

export default async (req: Request): Promise<Response> => {
  const authUser = await verifyBearerToken(req.headers.get('authorization'));
  const guestHeader = req.headers.get('x-guest-id') || '';
  const uid = authUser?.uid || (guestHeader ? `guest_${guestHeader.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)}` : 'anonymous');
  const url = new URL(req.url);

  if (req.method === 'GET') {
    const status = await getAuthoritativeCreditStatus(uid, authUser?.email, authUser?.idToken);
    return Response.json({
      credits: status.credits,
      creditsAllocated: status.creditsAllocated,
      refillAt: status.creditsRefillAt,
      creditsRefillAt: status.creditsRefillAt,
      refillInMs: status.refillInMs,
      exhausted: status.exhausted,
      countdownHHMMSS: status.countdownHHMMSS,
    });
  }

  if (req.method === 'POST' && url.pathname.endsWith('/topup')) {
    const body: any = await req.json().catch(() => ({}));
    const result = await applyAuthorizedTopupTransaction({
      uid,
      email: authUser?.email,
      idToken: authUser?.idToken,
      amount: Number(body?.amount) || 50,
    });
    if (!result.ok) {
      const failedResult = result as { ok: false; code: string; status: number; message: string };
      return Response.json(
        { success: false, code: failedResult.code, error: failedResult.message, message: failedResult.message },
        { status: failedResult.status }
      );
    }
    return Response.json({
      success: true,
      credits: result.credits,
      added: result.added,
      refillAt: result.refillAt,
    });
  }

  return Response.json({ error: 'Method not allowed' }, { status: 405 });
};
