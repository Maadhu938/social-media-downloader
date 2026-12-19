// Read one bounded part of a finite YouTube track near the requesting browser.
export const config = { runtime: 'edge' };

export default async function track(request) {
  const raw = new URL(request.url).searchParams.get('url');
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') || '');
  let url;
  try { url = new URL(raw); } catch { return new Response(null, {status:400}); }
  const size = Number(url.searchParams.get('clen'));
  if (request.method !== 'GET' || url.protocol !== 'https:' || url.port || url.username ||
      url.password || !url.hostname.endsWith('.googlevideo.com') || url.pathname !== '/videoplayback' ||
      !Number.isSafeInteger(size) || size <= 0 || !range ||
      +range[2] >= size || +range[2] < +range[1] || +range[2] - +range[1] >= 2097152) {
    return new Response(null, {status:400});
  }
  const part = await fetch(raw, {redirect:'manual', headers:{Range:range[0]}, signal:AbortSignal.timeout(20000)});
  const expected = `bytes ${range[1]}-${range[2]}/${size}`;
  const type = part.headers.get('content-type') || '';
  if (part.status !== 206 || part.headers.get('content-range') !== expected || !/^(audio|video)\/(mp4|webm)$/.test(type)) {
    await part.body?.cancel();
    return Response.json({upstream:part.status}, {status:502});
  }
  return new Response(part.body, {status:206, headers:{
    'Content-Type':type, 'Content-Range':expected, 'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff'
  }});
}
