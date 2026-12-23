// Public job API documented at https://save.brianrianrehan.com/docs
const origin = 'https://save.brianrianrehan.com';
const endpoint = origin + '/api/v1/download';

let setup, pending;

// Fetch public configuration and load the script while format lookup is running.
// The widget is only mounted when its container is visible.
export function preloadVerification() {
  setup ||= (async () => {
    const config = await fetch('/api/youtube-job', {cache:'no-store',signal:AbortSignal.timeout(8000)});
    if (!config.ok) throw Error('Verification unavailable. Please retry.');
    const {siteKey} = await config.json();
    if (!siteKey || window.turnstile) return siteKey;
    await new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      const fail = () => {
        clearTimeout(timer);
        script.remove();
        reject(Error('Could not load Cloudflare. Allow challenges.cloudflare.com and retry.'));
      };
      const timer = setTimeout(fail, 12000);
      script.onerror = fail;
      script.onload = () => { clearTimeout(timer); resolve(); };
      document.head.append(script);
    });
    return siteKey;
  })().catch(error => { setup = null; throw error; });
  return setup;
}

function showCheck(container) {
  container.scrollIntoView({block:'center', behavior:'instant'});
}

async function renderCheck(container, check) {
  const key = await preloadVerification();
  if (!key) return '';
  if (!check.active() || pending !== check) throw Error('Download changed. Please retry.');
  let widget, timer;
  try {
    return await new Promise((resolve,reject) => {
      check.cancel = () => reject(Error('Download changed. Please retry.'));
      const timeout = () => reject(Error('Verification expired. Press Retry to start a fresh check.'));
      timer = setTimeout(timeout, 120000);
      let errors = 0;
      widget = window.turnstile.render(container, {
        sitekey:key, action:'youtube_save', size:'flexible', callback:resolve,
        retry:'auto', 'retry-interval':2000,
        'before-interactive-callback':() => { if (check.used) showCheck(container); },
        'error-callback':code => {
          const config = /^(1101|1102|4000)/.test(String(code));
          if (config || ++errors >= 2) {
            reject(Error(config ? 'Cloudflare is not configured for this site.' :
              'Cloudflare could not verify this browser. Allow its widget and retry.'));
          }
          return true;
        },
        'expired-callback':timeout, 'timeout-callback':timeout
      });
    });
  } finally {
    clearTimeout(timer);
    if (widget !== undefined) window.turnstile.remove(widget);
  }
}

export function warmVerification(container, active) {
  if (pending && pending.active() && Date.now() < pending.expires) return pending;
  pending?.cancel?.();
  const check = {active, expires:Date.now() + 180000};
  pending = check;
  check.token = renderCheck(container,check).catch(error => {
    if (pending === check) pending = null;
    check.error = error;
    return null;
  });
  return check;
}

export async function verificationToken(container, status, active) {
  const check = warmVerification(container, active);
  if (check.used) throw Error('Finish the current check before starting another download.');
  check.used = true;
  status('Checking with Cloudflare…');
  const timer = setTimeout(() => {
    if (!active()) return;
    status('Complete the Cloudflare check below.');
    showCheck(container);
  }, 1500);
  try {
    const token = await check.token;
    if (token === null) throw check.error;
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

export async function prepareFile(id, type, quality, status, active, token = '', browserFirst = false) {
  if (!/^[\w-]{11}$/.test(id) || !['video','audio'].includes(type)) throw Error('Invalid request.');
  const video = type === 'video';
  const body = {
    url:'https://www.youtube.com/watch?v=' + id, format:type,
    outputFormat:video ? 'mp4' : 'mp3',
    ...(video ? {quality:/^\d{2,4}p$/.test(quality) ? quality : 'best'} : {})
  };
  const start = Date.now();
  let {downloadId,audioFile,browserJob} = await request('/api/youtube-job', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...body, token, browserFirst}),
    signal:AbortSignal.timeout(video ? 45000 : 220000)
  });
  if (browserJob && active()) {
    status('Waiting for the file service to start…');
    const job = await request(endpoint + '?wait=false', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      signal:AbortSignal.timeout(60000)
    });
    downloadId = job.downloadId;
  }
  if (!video && /^https:\/\/api\.samplecut\.app\/d\/[a-z0-9-]+$/i.test(audioFile)) return {href:audioFile};
  if (typeof downloadId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(downloadId)) throw Error('Invalid download ID.');
  const accepted = Date.now();
  while (Date.now() - accepted < 240000) {
    await new Promise(resolve => setTimeout(resolve, Date.now() - accepted < 30000 ? 1500 : 3000));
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
