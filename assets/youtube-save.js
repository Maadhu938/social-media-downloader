// Public job API documented at https://save.brianrianrehan.com/docs
const origin = 'https://save.brianrianrehan.com';
const endpoint = origin + '/api/v1/download';

let loading, pending;
async function renderCheck(container, active) {
  const config = await fetch('/api/youtube-job', {cache:'no-store',signal:AbortSignal.timeout(8000)});
  if (!config.ok) throw Error('Verification unavailable.');
  const {siteKey} = await config.json();
  if (!siteKey) return '';
  if (!window.turnstile) {
    loading ||= new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      const timer = setTimeout(() => { script.remove(); reject(Error('Cloudflare did not load.')); }, 10000);
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = () => { clearTimeout(timer); script.remove(); reject(Error('Cloudflare unavailable.')); };
      document.head.append(script);
    });
    try { await loading; } catch (error) { loading = null; throw error; }
  }
  if (!active() || container.childElementCount) throw Error('Another verification is active.');
  let widget, timer;
  try {
    return await new Promise((resolve,reject) => {
      timer = setTimeout(reject, 45000);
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

export function warmVerification(container, active) {
  if (pending && pending.active() && Date.now() < pending.expires) return pending;
  const check = {active, expires:Date.now() + 180000};
  check.token = renderCheck(container,active).catch(() => {
    if (pending === check) pending = null;
    return null;
  });
  pending = check;
  return check;
}

export async function verificationToken(container, status, active) {
  const check = warmVerification(container, active);
  if (check.used) throw Error('Verification already in use.');
  check.used = true;
  status('Checking with Cloudflare…');
  const timer = setTimeout(() => {
    status('Complete the Cloudflare check below.');
    container.scrollIntoView({block:'center'});
  }, 1800);
  try {
    const token = await check.token;
    if (token === null) throw Error('Verification failed.');
    return token;
  } finally {
    clearTimeout(timer);
    if (pending === check) pending = null;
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
  let {downloadId,audioFile,browserJob} = await request('/api/youtube-job', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...body, token}),
    signal:AbortSignal.timeout(video ? 45000 : 220000)
  });
  if (browserJob && active()) {
    status('Starting the download from your browser…');
    const job = await request(endpoint + '?wait=false', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      signal:AbortSignal.timeout(60000)
    });
    downloadId = job.downloadId;
  }
  if (!video && /^https:\/\/api\.samplecut\.app\/d\/[a-z0-9-]+$/i.test(audioFile)) return {href:audioFile};
  if (typeof downloadId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(downloadId)) throw Error('Invalid download ID.');
  const start = Date.now();
  while (Date.now() - start < 240000) {
    const elapsed = Date.now() - start;
    await new Promise(resolve => setTimeout(resolve, elapsed < 30000 ? 1500 : 3000));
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
