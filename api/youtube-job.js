const service = 'https://save.brianrianrehan.com/api/v1/download?wait=false';

async function verify(token, secret, hostname) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method:'POST', body:new URLSearchParams({secret, response:token}), signal:AbortSignal.timeout(10000)
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true && result.action === 'youtube_save' && result.hostname === hostname;
}

async function audioBackup(url) {
  const response = await fetch('https://api.samplecut.app/v1/downloads', {
    method:'POST', headers:{'Content-Type':'application/json','X-Client-Name':'ClipHarbor'},
    body:JSON.stringify({url, format:'mp3'}), signal:AbortSignal.timeout(175000)
  });
  if (!response.ok) return null;
  const data = await response.json();
  if (!data.full || data.format !== 'mp3' || !(data.track_duration_sec > 0) ||
      !/^https:\/\/api\.samplecut\.app\/d\/[a-z0-9-]+$/i.test(data.download_url)) return null;
  return {audioFile:data.download_url};
}

export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim() || '';
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim() || '';
  const fail = status => res.status(status).json({success:false});
  if (Boolean(siteKey) !== Boolean(secret)) return fail(503);
  if (req.method === 'GET') return res.status(200).json({siteKey});
  if (req.method !== 'POST') return fail(405);
  const {url, format, quality, token} = req.body || {};
  if (typeof url !== 'string' || !/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(url)
      || !['video','audio'].includes(format)) return fail(400);
  if (secret) {
    const host = (req.headers.host || '').split(':')[0].toLowerCase();
    if (!await verify(token, secret, host).catch(() => false)) return fail(403);
  }
  // Let supported browsers submit directly after server-side verification.
  // Older clients and retry requests retain the server-side provider chain.
  if (req.body.browserFirst === true) {
    return res.status(200).json({success:true,data:{browserJob:true}});
  }
  const video = format === 'video';
  const body = {url, format, outputFormat:video ? 'mp4' : 'mp3'};
  if (video) body.quality = typeof quality === 'string' && /^\d{2,4}p$/.test(quality) ? quality : 'best';
  try {
    const r = await fetch(service, {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body), signal:AbortSignal.timeout(20000)});
    const job = r.ok && await r.json();
    if (job?.success && job.data?.downloadId) {
      return res.status(200).json({success:true,data:{downloadId:job.data.downloadId}});
    }
    if ([400,401,403,409,429].includes(r.status)) return fail(r.status === 403 ? 422 : r.status);
  } catch { /* Try the audio provider below. */ }
  if (!video) {
    const data = await audioBackup(url).catch(() => null);
    if (data) return res.status(200).json({success:true,data});
  }
  // Only after verification. Some provider requests time out on the hosting network.
  return res.status(200).json({success:true,data:{browserJob:true}});
}
