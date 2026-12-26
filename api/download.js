/**
 * ClipHarbor Unified Dispatcher API
 * Automatically detects platform (Instagram, Facebook, Pinterest, YouTube)
 * and resolves video download metadata and streams.
 */

import { getInstagramMedia, instagramLink, extractViaMobileApi, resolveInstagramUrl } from './instagram.js';
import { getFacebookMedia } from './facebook.js';
import { getPinterestMedia } from './pinterest.js';
import { getYouTubeMedia, youtubeTracks, extractYouTubeId } from './youtube.js';
import { fetchFromRapidApi } from './rapidapi.js';

export function detectPlatform(url) {
  if (!url) return null;
  let host;
  try {
    const value = url.trim();
    host = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value).hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
  const matches = (...domains) => domains.some(domain => host === domain || host.endsWith('.' + domain));
  if (matches('instagram.com', 'ig.me')) return 'instagram';
  if (matches('facebook.com', 'fb.watch', 'fb.com')) return 'facebook';
  if (matches('pin.it') || /(^|\.)pinterest\.(?:com|(?:com?\.)?[a-z]{2})$/.test(host)) return 'pinterest';
  if (matches('youtube.com', 'youtu.be')) return 'youtube';
  if (matches('tiktok.com')) return 'tiktok';
  if (matches('twitter.com', 'x.com')) return 'twitter';
  return null;
}

// Primary and secondary backend URLs for automatic failover.
// YTDLP_BACKEND_URL = primary (old Render account)
// YTDLP_BACKEND_URL_2 = secondary (new Render account)
// Requests try primary first, fall over to secondary on failure.
const backendUrls = [
  (process.env.YTDLP_BACKEND_URL || 'https://clipharbor-qv39.onrender.com').replace(/\/+$/, ''),
  process.env.YTDLP_BACKEND_URL_2?.replace(/\/+$/, '')
].filter(Boolean);

let preferredBackend = 0; // tracks which one last worked

function getBackendUrl() {
  return backendUrls[preferredBackend] || backendUrls[0];
}

function backendOrder() {
  return [preferredBackend, ...backendUrls.map((_, i) => i).filter(i => i !== preferredBackend)];
}

// An early Instagram or RapidAPI result may still need Render to extract MP3.
// Remember a recent success, but keep the actual selection local to this request.
let processorUntil = 0;
function rememberBackend(idx) {
  preferredBackend = idx;
  processorUntil = Date.now() + 60000;
  return backendUrls[idx];
}

async function findProcessor() {
  if (backendUrls.length === 1 || processorUntil > Date.now()) return getBackendUrl();
  for (const idx of backendOrder()) {
    try {
      const response = await fetch(backendUrls[idx] + '/health', {signal: AbortSignal.timeout(4500)});
      if (response.ok && (await response.json()).has_ffmpeg) return rememberBackend(idx);
    } catch { /* Try the other configured processor. */ }
  }
  return getBackendUrl();
}

function classify(opt) {
  if (opt.type) return opt.type;
  if (/^(audio only|audio track|original audio|mp3 audio)/i.test(opt.label) ||
      /^(m4a|aac|mp3|ogg|opus|wav|flac|weba)$/i.test(opt.format)) return 'audio';
  return /^(jpe?g|webp|png|gif)$/i.test(opt.format) ? 'image' : 'video';
}

const COOKIE_ERROR_PATTERN = /invalid\s+netscape|netscape\s+format|cookies?\s*file|cookies?\.txt|skipping\s+cookie|loaderror|server\s+authentication\s+configuration/i;
const SECRET_ERROR_PATTERN = /sessionid|csrftoken|ds_user_id|sapisid|__secure-|login_info|po_token|x-rapidapi-key|rapidapi|api[_-]?key|authorization|bearer\s+|set-cookie|client[_-]?secret|password|\/tmp\/|\/app\/|\/etc\/|\/var\/|[a-z]:\\|(?:\\t|\t)(?:TRUE|FALSE)(?:\\t|\t)/i;

// Strip yt-dlp technical noise and secrets so users never see raw extractor errors or credentials.
export function sanitizeError(msg) {
  if (!msg) return 'Failed to process this link.';
  const raw = String(msg);
  if (COOKIE_ERROR_PATTERN.test(raw)) {
    return 'The media service encountered a configuration issue. Please try again later.';
  }
  if (SECRET_ERROR_PATTERN.test(raw)) {
    return 'The media service could not process this link right now. Please try again later.';
  }
  if (/sign in to confirm|not a bot|cookies-from-browser/i.test(raw)) {
    return 'YouTube requires verification for this link. No downloadable tracks were returned.';
  }
  if (/private or restricted|private video|private account|age.restrict|certain audiences/i.test(raw)) {
    return 'This content is private or restricted by the source.';
  }
  if (/IP address is blocked|Domain Not Found|Unsupported URL|unable to download webpage/i.test(raw)) {
    return 'The source could not provide a downloadable file. Check the public post link or try another post.';
  }
  const cleaned = raw
    .replace(/No video formats found[^!]*!/i, 'No downloadable formats found for this link.')
    .replace(/https?:\/\/[^\s]*[?&][^\s]*/gi, '[link]')
    .replace(/please report this issue[^\.]*/i, '')
    .replace(/ERROR:\s*\[[^\]]+\]\s*/gi, '')
    .replace(/yt-dlp[^\.]*\./gi, '')
    .replace(/\bat\s+\S+\s+\([^)]*\)/g, '')
    .replace(/\S{60,}/g, '[redacted]')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || 'Failed to process this link.';
}

export function prepareDownloads(media, platform, backend = getBackendUrl()) {
  if (media.items?.length) {
    media.items = media.items.map(item => prepareDownloads(item, platform, backend));
  }
  let options = (media.downloadOptions || [])
    .filter(o => /^https?:\/\//i.test(o?.url) && URL.canParse(o.url))
    .map(o => ({ ...o, type: classify(o) }));
  if (platform === 'youtube') options = youtubeTracks(options);
  const videos = options.filter(o => o.type === 'video');
  const valid = options.filter(o => {
    if (o.type === 'audio') return !videos.some(v => v.url === o.url);
    return platform !== 'youtube' || o.type !== 'video' || o.audioUrl || (o.hasAudio !== false && !/video only/i.test(o.label));
  });

  // Native scrapers and older servers can return just a progressive video.
  const source = videos.find(v => v.hasAudio !== false && !/video only/i.test(v.label)
    && !v.url.includes('/mux?') && /(^|\.)(googlevideo\.com|cdninstagram\.com|fbcdn\.net|pinimg\.com|twimg\.com|tiktokcdn(?:-us)?\.com|tiktokv\.com|byteoversea\.com|muscdn\.com)$/i.test(new URL(v.url).hostname));
  // For older extraction responses the audio may exist only inside the mux URL.
  const youtubeMux = platform === 'youtube' && videos.find(v => new URL(v.url).pathname === '/mux');
  const nested = youtubeMux && new URL(youtubeMux.url).searchParams;
  const audioSource = source?.url || (nested && (nested.get('audio_url') || nested.get('video_url')));
  if (audioSource && !valid.some(o => o.type === 'audio')) {
    // Prefer copy-based audio (m4a/webm) over mp3 re-encoding for speed.
    let audioFormat = 'mp3';
    try {
      const aq = new URL(audioSource).searchParams;
      const mime = aq.get('mime') || '';
      const itag = aq.get('itag') || '';
      if (mime === 'audio/webm' || ['251', '250', '249'].includes(itag)) audioFormat = 'webm';
      else if (mime === 'audio/mp4' || ['141', '140', '139'].includes(itag)) audioFormat = 'm4a';
    } catch { /* keep mp3 */ }
    const params = new URLSearchParams({ url: audioSource, format: audioFormat, filename: platform + '_' + (media.id || 'media') + '_audio.' + audioFormat });
    valid.push({ type: 'audio', label: 'Audio Only', format: audioFormat, url: backend + '/audio?' + params });
  }

  media.downloadOptions = valid.map((opt, idx) => {
    const audio = opt.type === 'audio';
    const format = opt.format || (audio ? 'audio' : opt.type === 'image' ? 'jpg' : 'mp4');
    const track = audio && platform === 'youtube' && opt.quality ? 'audio_' + opt.quality : 'audio';
    const filename = [platform, media.id || 'media', audio ? track : opt.quality || idx].join('_')
      .replace(/[^a-zA-Z0-9_.-]/g, '_') + '.' + format;
    let url = new URL(opt.url);
    // Native, legacy and third-party video results must also pass the required audio map.
    if (platform === 'youtube' && opt.type === 'video') {
      const wrapped = url.pathname === '/stream' && url.hostname === new URL(backend).hostname;
      const raw = wrapped ? url.searchParams.get('url') : opt.url;
      const direct = URL.canParse(raw) && new URL(raw);
      const google = direct && /(^|\.)googlevideo\.com$/i.test(direct.hostname);
      const combined = google && (/^(18|22|37|38)$/.test(direct.searchParams.get('itag'))
        || (wrapped && opt.instant && opt.hasAudio));
      if (combined && !opt.audioUrl && opt.hasAudio !== false) {
        const quality = opt.quality || 'Original';
        const mp4 = filename.replace(/\.[^.]+$/, '.mp4');
        const stream = backend + '/stream?' + new URLSearchParams({url:raw, filename:mp4});
        return {type:'video', quality, format:'mp4', hasAudio:true, label:quality + ' Video with sound',
          instant:true, filename:mp4, sizeEstimate:opt.sizeEstimate || null, url:stream, proxyUrl:stream};
      }
      if (wrapped) {
        if (!google) return null;
        url = new URL(backend + '/mux?' + new URLSearchParams({video_url:raw, filename}));
      }
      if (url.pathname !== '/mux' || url.hostname !== new URL(backend).hostname) {
        if (!/(^|\.)googlevideo\.com$/i.test(url.hostname)) return null;
        url = new URL(backend + '/mux');
        url.searchParams.set('video_url', opt.url);
        if (opt.audioUrl) url.searchParams.set('audio_url', opt.audioUrl);
        url.searchParams.set('filename', filename.replace(/\.[^.]+$/, '.mp4'));
      }
      url = new URL(backend + '/mux' + url.search);
      url.searchParams.set('require_audio', '1');
      const quality = opt.quality || 'Original';
      return { type: 'video', quality, format: 'mp4', hasAudio: true, label: quality + ' Video with sound',
        filename: filename.replace(/\.[^.]+$/, '.mp4'), sizeEstimate: null, url: url.href, proxyUrl: url.href };
    }
    if (platform === 'youtube' && audio && /(^|\.)googlevideo\.com$/i.test(url.hostname)
        && ['m4a', 'webm', 'mp3'].includes(format)) {
      const endpoint = format === 'mp3' ? '/audio' : '/stream';
      const params = format === 'mp3'
        ? new URLSearchParams({ url: opt.url, format, filename })
        : new URLSearchParams({ url: opt.url, filename });
      return { ...opt, filename, label: 'Audio Only', proxyUrl: backend + endpoint + '?' + params,
        alternateUrl: '/api/proxy?' + new URLSearchParams({ url: opt.url, filename }) };
    }
    const processed = /^\/(audio|mux|stream)$/.test(url.pathname) && url.hostname === new URL(backend).hostname;
    // Use the configured external scheme, including behind a TLS-terminating proxy.
    const proxyUrl = processed ? backend + url.pathname + url.search
      : '/api/proxy?' + new URLSearchParams({ url: opt.url, filename });
    return { ...opt, url: processed ? proxyUrl : opt.url, format, label: audio ? 'Audio Only' : opt.label, filename, proxyUrl };
  }).filter(Boolean);
  if (platform === 'youtube') {
    const tracks = media.downloadOptions.filter(o => o.type === 'audio');
    const original = tracks.find(o => o.format === 'm4a') || tracks[0];
    if (original && !tracks.some(o => o.format === 'mp3')) {
      const source = new URL(original.proxyUrl, backend).searchParams.get('url');
      if (source && URL.canParse(source) && /(^|\.)googlevideo\.com$/i.test(new URL(source).hostname)) {
        const filename = 'youtube_' + media.id + '_audio.mp3';
        const url = backend + '/audio?' + new URLSearchParams({url:source, format:'mp3', filename});
        media.downloadOptions.push({type:'audio', label:'Audio Only', format:'mp3', filename, url, proxyUrl:url});
      }
    }
  }
  const playable = media.downloadOptions.filter(o => o.type === 'video');
  if (playable.length && !media.videoUrl && !playable[0].url.includes('/mux?')) media.videoUrl = playable[0].url;
  if (!playable.length) media.videoUrl = null;
  if (platform === 'youtube' && playable.length) {
    // Never send the first raw adaptive video stream to the player on its own.
    const preview = playable.find(v => v.quality === '360p') || playable.at(-1);
    const pul = new URL(preview.url);
    if (pul.pathname === '/stream' && pul.hostname === new URL(backend).hostname) {
      // Progressive passthrough already has audio; play it directly.
      media.videoUrl = pul.searchParams.get('url') || preview.url;
      media.previewAudioUrl = null;
      media.previewMuxUrl = null;
    } else {
      const input = pul.searchParams;
      media.videoUrl = input.get('video_url');
      media.previewAudioUrl = input.get('audio_url');
      media.previewMuxUrl = preview.url + '&preview=1';
    }
  }
  if (platform === 'youtube' && !media.downloadOptions.some(o => o.type !== 'image')) {
    throw new Error('No YouTube video with sound was available for this link.');
  }
  return media;
}

function usableMedia(data, platform, url, backend) {
  if (!data?.downloadOptions?.length) return null;
  const media = { ...data, platform };
  if (platform === 'youtube') media.id = extractYouTubeId(url) || data.id;
  const prepared = prepareDownloads(media, platform, backend);
  if (backendUrls.length > 1) {
    const alternate = backendUrls.find(base => base !== backend);
    const addFallback = option => {
      if (alternate && (option.proxyUrl.startsWith(backend + '/mux?') ||
          option.proxyUrl.startsWith(backend + '/audio?') ||
          option.proxyUrl.startsWith(backend + '/stream?'))) {
        option.fallbackBackend = alternate;
      }
    };
    for (const item of [prepared, ...(prepared.items || [])]) item.downloadOptions.forEach(addFallback);
  }
  if (!prepared.downloadOptions.length) return null;
  return prepared;
}

async function fetchFromYtDlpBackend(url, platform) {
  let error;
  let available;
  for (const idx of backendOrder()) {
    const base = backendUrls[idx];
    try {
      const res = await fetch(base + '/extract?url=' + encodeURIComponent(url), {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(25000)
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        const data = usableMedia(json.data, platform, url, base);
        if (data) return { data, backend: rememberBackend(idx) };
      }
      // A working extractor can decline one URL and still process another provider's tracks.
      if ([400, 422].includes(res.status) && typeof json?.detail === 'string') {
        available ??= idx;
        error = sanitizeError(json.detail);
        if (!COOKIE_ERROR_PATTERN.test(json.detail) && !SECRET_ERROR_PATTERN.test(json.detail) &&
            /private or restricted|private video|private account|age.restrict|certain audiences/i.test(json.detail)) {
          return { restricted: true, error: 'This content is private or restricted by the source.' };
        }
      }
    } catch (err) {
      console.warn('Media backend unavailable:', idx, err.name);
    }
  }
  return { error, backend: available === undefined ? null : rememberBackend(available) };
}

// Auto and the named tabs share the same resolver.
async function resolveMedia(url, platform, retry = false) {
  const videoId = platform === 'youtube' && extractYouTubeId(url);
  if (videoId) url = 'https://www.youtube.com/watch?v=' + videoId;
  if (platform === 'instagram') url = await resolveInstagramUrl(url);
  const ig = platform === 'instagram' && instagramLink(url);
  let backend;
  let error;

  async function prepare(data) {
    if (!data?.downloadOptions?.length) return null;
    if (!backend && data.downloadOptions.some(o => o && classify(o) === 'video')
        && (platform === 'youtube' || !data.downloadOptions.some(o => o && classify(o) === 'audio'))) {
      backend = await findProcessor();
    }
    const media = usableMedia(data, platform, url, backend || getBackendUrl());
    // These links were issued to another extractor. Use them for the format
    // list, and have the file provider resolve its own inputs from the video ID.
    if (videoId && media) {
      media.externalTracks = true;
      const seen = new Set();
      media.downloadOptions = media.downloadOptions.filter(o => {
        if (o.type !== 'audio') return true;
        if (seen.has(o.format)) return false;
        seen.add(o.format);
        return true;
      });
    }
    return media;
  }

  if (ig) {
    const media = await prepare(await extractViaMobileApi(ig));
    if (media) return media;
  }
  async function rapid() {
    if (!process.env.RAPIDAPI_KEY) return null;
    try {
      let result = await fetchFromRapidApi(url, platform, retry);
      if (!result && videoId) result = await fetchFromRapidApi('https://youtu.be/' + videoId, platform);
      return await prepare(result);
    } catch (err) {
      console.warn('Unusable RapidAPI result:', err.name);
      return null;
    }
  }

  if (!videoId) {
    const media = await rapid();
    if (media) return media;
  }
  // Give the cookie-enabled extractor a head start. A sleeping host should
  // not make YouTube wait for both Render timeouts before trying RapidAPI.
  const extraction = fetchFromYtDlpBackend(url, platform);
  let backup;
  if (videoId && process.env.RAPIDAPI_KEY) {
    let timer;
    const early = await Promise.race([extraction, new Promise(resolve => {
      timer = setTimeout(resolve, 2000);
    })]);
    clearTimeout(timer);
    if (!early) {
      backup = rapid();
      const first = await Promise.race([extraction, backup.then(media => ({media}))]);
      if (first.media) return first.media;
    }
  }
  const result = await extraction;
  if (result.restricted) throw new Error(result.error);
  if (result.data) return result.data;
  backend = result.backend;
  error = result.error;
  if (videoId) {
    const media = await (backup || rapid());
    if (media) return media;
  }

  const native = {
    instagram: () => getInstagramMedia(url, Boolean(ig)),
    facebook: () => getFacebookMedia(url),
    pinterest: () => getPinterestMedia(url),
    youtube: async () => {
      backend ||= await findProcessor();
      return getYouTubeMedia(url, backend);
    }
  }[platform];
  if (native) {
    try {
      const media = await prepare(await native());
      if (media) return media;
    } catch (err) {
      error ||= sanitizeError(err.message);
    }
  }
  const failure = new Error(error || 'No downloadable media found. Check that the link is public.');
  failure.retryable = !error || /no (?:downloadable )?(?:media|video|formats)|timed? out|temporar|could not find media|could not provide (?:a downloadable file|media)/i.test(error);
  throw failure;
}

export default async function handler(req, res) {
  // CORS setup
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  const sendJson = (status, data) => {
    if (typeof res.status === 'function') {
      return res.status(status).json(data);
    }
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(data));
  };

  if (req.method === 'OPTIONS') {
    return res.status ? res.status(200).end() : res.end();
  }

  // Parse body or query
  let url = '';
  let requestedPlatform = '';

  if (req.method === 'POST') {
    let body = req.body;
    if (!body) {
      try {
        const chunks = [];
        for await (const chunk of req) {
          chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks).toString('utf8');
        if (raw) body = JSON.parse(raw);
      } catch (e) {
        body = {};
      }
    } else if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch (e) {
        body = {};
      }
    }
    url = body?.url || '';
    requestedPlatform = body?.platform || '';
  } else {
    url = req.query?.url || '';
    requestedPlatform = req.query?.platform || '';
  }

  if (typeof url !== 'string' || !url.trim()) {
    return sendJson(400, {
      success: false,
      error: 'Paste a link to a post, Story or video.'
    });
  }

  url = url.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const platform = detectPlatform(url);
  if (platform && requestedPlatform && requestedPlatform !== 'auto' && platform !== requestedPlatform) {
    return sendJson(400, { success: false, error: 'Choose Auto or paste a link from the selected platform.' });
  }

  if (!platform) {
    return sendJson(400, {
      success: false,
      error: 'Unsupported link. ClipHarbor currently supports Instagram, TikTok, YouTube, Facebook, Pinterest, and Twitter / X.'
    });
  }

  try {
    const data = await resolveMedia(url, platform, req.body?.retry === true);
    return sendJson(200, {success: true, data});
  } catch (err) {
    return sendJson(502, { success: false, platform, retryable: Boolean(err.retryable), error: sanitizeError(err.message) });
  }
}
