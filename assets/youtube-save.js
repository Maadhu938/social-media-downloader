// Public job API documented at https://save.brianrianrehan.com/docs
const origin = 'https://save.brianrianrehan.com';
const endpoint = origin + '/api/v1/download';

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
  if (!res.ok) throw Error('Download service unavailable.');
  const json = await res.json();
  if (!json.success || !json.data) throw Error('Could not prepare this file.');
  return json.data;
}

export async function prepareFile(id, type, quality, status, active) {
  if (!/^[\w-]{11}$/.test(id) || !['video','audio'].includes(type)) throw Error('Invalid request.');
  const video = type === 'video';
  const body = {
    url:'https://www.youtube.com/watch?v=' + id, format:type,
    outputFormat:video ? 'mp4' : 'mp3',
    ...(video ? {quality:/^\d{2,4}p$/.test(quality) ? quality : 'best'} : {})
  };
  const {downloadId} = await request(endpoint + '?wait=false', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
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
