// Public job API documented at https://save.brianrianrehan.com/docs
const origin = 'https://save.brianrianrehan.com';
const endpoint = origin + '/api/v1/download';

let loading;
export async function verificationToken(container, status, active) {
  const config = await fetch('/api/youtube-job', {cache:'no-store',signal:AbortSignal.timeout(12000)});
  if (!config.ok) throw Error('Verification unavailable.');
  const {siteKey} = await config.json();
  if (!siteKey) return '';
  status('Complete the Cloudflare check to prepare your file.');
  if (!window.turnstile) {
    loading ||= new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
    try { await loading; } catch (error) { loading = null; throw error; }
  }
  if (!active() || container.childElementCount) throw Error('Another verification is active.');
  container.scrollIntoView({block:'nearest'});
  let widget, timer;
  try {
    return await new Promise((resolve,reject) => {
      timer = setTimeout(reject, 150000);
      widget = window.turnstile.render(container, {
        sitekey:siteKey, action:'youtube_save', size:'flexible', callback:resolve,
        'error-callback':reject, 'expired-callback':reject, 'timeout-callback':reject
      });
    });
  } finally {
    clearTimeout(timer);
    if (widget !== undefined) window.turnstile.remove(widget);
  }
}

export function completedFile(job, id) {
  if (job.status !== 'completed' || job.fileAvailable === false ||
      !Number.isSafeInteger(job.sizeBytes) || job.sizeBytes <= 0) return null;
  const url = new URL(job.downloadUrl);
  if (url.origin !== origin || url.username || url.password ||
      url.pathname !== '/api/download/' + id + '/file' || !url.searchParams.get('token')) return null;
  return {href:job.downloadUrl, bytes:job.sizeBytes};
}

async function request(url, options) {
  const res = await fetch(url, {cache:'no-store', credentials:'omit', referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(30000), ...options});
  if (res.status === 403 && url === '/api/youtube-job') throw new DOMException('Verification failed','SecurityError');
  if (!res.ok) throw Error('Download service unavailable.');
  const json = await res.json();
  if (!json.success || !json.data) throw Error('Could not prepare this file.');
  return json.data;
}

export async function prepareFile(id, type, quality, status, active, token = '') {
  if (!/^[\w-]{11}$/.test(id) || !['video','audio'].includes(type)) throw Error('Invalid request.');
  const video = type === 'video';
  const body = {
    url:'https://www.youtube.com/watch?v=' + id, format:type,
    outputFormat:video ? 'mp4' : 'mp3',
    ...(video ? {quality:/^\d{2,4}p$/.test(quality) ? quality : 'best'} : {})
  };
  const {downloadId,audioFile} = await request('/api/youtube-job', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...body, token}),
    signal:AbortSignal.timeout(video ? 45000 : 220000)
  });
  if (!video && /^https:\/\/api\.samplecut\.app\/d\/[a-z0-9-]+$/i.test(audioFile)) return {href:audioFile};
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(downloadId)) throw Error('Invalid download ID.');
  const start = Date.now();
  while (Date.now() - start < 240000) {
    await new Promise(resolve => setTimeout(resolve, 4000));
    if (!active()) throw new DOMException('Canceled','AbortError');
    const job = await request(endpoint + '/' + downloadId);
    if (job.status === 'completed') {
      const file = completedFile(job, downloadId);
      if (file) return file;
      break;
    }
    if (['failed','cancelled','expired'].includes(job.status)) break;
    const progress = Number(job.progress);
    const action = job.status === 'converting' ? (video ? 'Combining video and sound' : 'Converting audio')
      : progress > 0 && progress < 100 ? 'Preparing ' + Math.floor(progress) + '%' : 'Preparing your file';
    status(action + ' · ' + Math.round((Date.now() - start) / 1000) + 's');
  }
  throw Error('No completed file was returned.');
}
