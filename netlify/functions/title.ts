export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }
  try {
    const body: any = await req.json();
    const message = body?.message;
    if (!message || typeof message !== 'string') {
      return Response.json({ title: 'New Conversation' });
    }
    const clean = message.replace(/[#*`_~[\]()]/g, '').trim();
    const stripped = clean
      .replace(/^(can you (please )?|please |could you |how to |what is |explain |tell me about |generate |create |write |build )/i, '')
      .trim();
    const words = stripped.split(/\s+/).slice(0, 5).join(' ');
    const title = words ? (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 32) : 'New Conversation';
    return Response.json({ title });
  } catch {
    return Response.json({ title: 'New Conversation' });
  }
};
