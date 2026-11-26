export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }
  const body: any = await req.json().catch(() => ({}));
  const url = body?.url;
  if (!url || typeof url !== 'string') {
    return Response.json({ error: 'URL is required.' }, { status: 400 });
  }

  try {
    const parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      return Response.json({ error: 'Only HTTP and HTTPS URLs are supported.' }, { status: 400 });
    }
    const hostname = parsedUrl.hostname.toLowerCase();
    const port = parsedUrl.port;
    if (port && !['80', '443', '8080', '8443'].includes(port)) {
      return Response.json({ error: 'Access to non-standard or internal ports is forbidden.' }, { status: 403 });
    }
    const isPrivateOrInternal =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      hostname === 'metadata.google.internal' ||
      hostname === 'metadata' ||
      hostname.endsWith('.internal') ||
      hostname.endsWith('.local') ||
      hostname.startsWith('127.') ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.') ||
      hostname.startsWith('0.') ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname) ||
      /^0x[0-9a-f]+$/i.test(hostname) ||
      /^\d+$/.test(hostname) ||
      /^0[0-7]+$/.test(hostname);

    if (isPrivateOrInternal) {
      return Response.json({ error: 'Access to private, loopback, or internal cloud metadata targets is forbidden.' }, { status: 403 });
    }

    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Compatible; INFRA/1.0; +https://infra.ai)' },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      return Response.json({ error: `Failed to fetch URL: HTTP ${response.status}` }, { status: response.status });
    }
    const htmlText = await response.text();
    const titleMatch = htmlText.match(/<title[^>]*>([^<]+)<\/title>/i);
    const cleanText = htmlText
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 4000);

    return Response.json({
      url,
      title: titleMatch ? titleMatch[1].trim() : parsedUrl.hostname,
      description: '',
      content: cleanText,
    });
  } catch (err: any) {
    return Response.json({ error: err?.message || 'Failed to retrieve webpage.' }, { status: 500 });
  }
};
