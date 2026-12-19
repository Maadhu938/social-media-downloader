/**
 * ClipHarbor Unified Dispatcher API
 * Automatically detects platform (Instagram, Facebook, Pinterest, YouTube)
 * and resolves video download metadata and streams.
 */

import { getInstagramMedia, instagramLink, extractViaMobileApi } from './instagram.js';
import { getFacebookMedia } from './facebook.js';
import { getPinterestMedia } from './pinterest.js';
import { getYouTubeMedia } from './youtube.js';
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
  if (matches('instagram.com')) return 'instagram';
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
  (process.env.YTDLP_BACKEND_URL || 'https://savemanager-api.onrender.com').replace(/\/+$/, ''),
  process.env.YTDLP_BACKEND_URL_2?.replace(/\/+$/, '')
].filter(Boolean);

let preferredBackend = 0; // tracks which one last worked

function getBackendUrl() {
  return backendUrls[preferredBackend] || backendUrls[0];
}

// getBackendUrl() returns the currently preferred backend (primary or secondary after failover)

function classify(opt) {
  if (opt.type) return opt.type;
  if (/^(audio only|audio track|original audio|mp3 audio)/i.test(opt.label) ||
      /^(m4a|aac|mp3|ogg|opus|wav|flac|weba)$/i.test(opt.format)) return 'audio';
  return /^(jpe?g|webp|png|gif)$/i.test(opt.format) ? 'image' : 'video';
}

// Strip yt-dlp technical noise so users never see raw extractor errors.
function sanitizeError(msg) {
  if (!msg) return 'Failed to process this link.';
  const cleaned = String(msg)
    .replace(/No video formats found[^!]*!/i, 'No downloadable formats found for this link.')
    .replace(/please report this issue[^\.]*/i, '')
    .replace(/ERROR:\[[^\]]+\]/gi, '')
    .replace(/yt-dlp[^\.]*\./gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || 'Failed to process this link.';
}

export function prepareDownloads(media, platform) {
  if (media.items?.length) {
    media.items = media.items.map(item => prepareDownloads(item, platform));
  }
  const options = (media.downloadOptions || [])
    .filter(o => /^https?:\/\//i.test(o?.url))
    .map(o => ({ ...o, type: classify(o) }));
  const videos = options.filter(o => o.type === 'video');
  const valid = options.filter(o => {
    if (o.type === 'audio') return !videos.some(v => v.url === o.url);
    return platform !== 'youtube' || o.type !== 'video' || (o.hasAudio !== false && !/video only/i.test(o.label));
  });

  // Native scrapers and older servers can return just a progressive video.
  const source = videos.find(v => v.hasAudio !== false && !/video only/i.test(v.label)
    && !v.url.includes('/mux?') && /(^|\.)(googlevideo\.com|cdninstagram\.com|fbcdn\.net|pinimg\.com|twimg\.com|tiktokcdn(?:-us)?\.com|tiktokv\.com|byteoversea\.com|muscdn\.com)$/i.test(new URL(v.url).hostname));
  if (source && !valid.some(o => o.type === 'audio')) {
    const params = new URLSearchParams({ url: source.url, filename: platform + '_' + (media.id || 'media') + '_audio.mp3' });
    valid.push({ type: 'audio', label: 'Audio Only', format: 'mp3', url: getBackendUrl() + '/audio?' + params });
  }

  media.downloadOptions = valid.map((opt, idx) => {
    const audio = opt.type === 'audio';
    const format = opt.format || (audio ? 'audio' : opt.type === 'image' ? 'jpg' : 'mp4');
    const filename = [platform, media.id || 'media', audio ? 'audio' : opt.quality || idx].join('_')
      .replace(/[^a-zA-Z0-9_.-]/g, '_') + '.' + format;
    let url = new URL(opt.url);
    // Native, legacy and third-party video results must also pass the required audio map.
    if (platform === 'youtube' && opt.type === 'video') {
      if (url.pathname !== '/mux' || url.hostname !== new URL(getBackendUrl()).hostname) {
        if (!/(^|\.)googlevideo\.com$/i.test(url.hostname)) return null;
        url = new URL(getBackendUrl() + '/mux');
        url.searchParams.set('video_url', opt.url);
        url.searchParams.set('filename', filename.replace(/\.[^.]+$/, '.mp4'));
      }
      url = new URL(getBackendUrl() + '/mux' + url.search);
      url.searchParams.set('require_audio', '1');
      const quality = opt.quality || 'Original';
      return { ...opt, format: 'mp4', hasAudio: true, label: quality + ' Video with sound',
        filename: filename.replace(/\.[^.]+$/, '.mp4'), sizeEstimate: null, url: url.href, proxyUrl: url.href };
    }
    const processed = /^\/(audio|mux)$/.test(url.pathname) && url.hostname === new URL(getBackendUrl()).hostname;
    // Use the configured external scheme, including behind a TLS-terminating proxy.
    const proxyUrl = processed ? getBackendUrl() + url.pathname + url.search
      : '/api/proxy?' + new URLSearchParams({ url: opt.url, filename });
    return { ...opt, format, label: audio ? 'Audio Only' : opt.label, filename, proxyUrl };
  }).filter(Boolean);
  if (!media.downloadOptions.some(o => o.type === 'video')) media.videoUrl = null;
  if (platform === 'youtube' && !media.downloadOptions.some(o => o.type !== 'image')) {
    throw new Error('No YouTube video with sound was available for this link.');
  }
  return media;
}

async function fetchFromYtDlpBackend(url) {
  // Try preferred backend first, then the other one if it fails.
  const order = preferredBackend === 0
    ? [0, 1].filter(i => i < backendUrls.length)
    : [preferredBackend, ...backendUrls.map((_, i) => i).filter(i => i !== preferredBackend)];

  for (const idx of order) {
    const base = backendUrls[idx];
    try {
      const res = await fetch(`${base}/extract?url=${encodeURIComponent(url)}`, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(45000)
      });
      const json = await res.json().catch(() => null);
      if (res.ok && json && json.success && json.data?.downloadOptions?.length) {
        preferredBackend = idx; // remember this one worked
        return { data: json.data, error: null };
      }
      if (typeof json?.detail === 'string') {
        let detailMsg = json.detail;
        if (detailMsg.includes("isn't available to everyone") || detailMsg.includes("certain audiences")) {
          detailMsg = "This Instagram Reel has audience or age restrictions set by the creator, and cannot be downloaded without logging into Instagram.";
        }
        preferredBackend = idx;
        return { data: null, error: detailMsg };
      }
      // Non-success response — try next backend
      console.warn(`Backend ${idx} returned non-success, trying next...`);
    } catch (err) {
      console.warn(`Backend ${idx} (${base}) unreachable:`, err.message);
      // Try next backend
    }
  }
  return { data: null, error: null };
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
    let mediaData = null;
    let nativeError = null;

    // Parse Instagram link type upfront for all Instagram URLs
    const ig = platform === 'instagram' ? instagramLink(url) : null;

    // Step 1: Instagram mobile API - works for post, reel, story without any backend
    if (platform === 'instagram' && ig) {
      mediaData = await extractViaMobileApi(ig);
    }

    // Step 2: yt-dlp backend FIRST for YouTube — only it pairs video+audio for muxing.
    // RapidAPI returns video-only YouTube URLs that fail at ffmpeg.
    if (!mediaData && platform === 'youtube') {
      const ytdlpResult = await fetchFromYtDlpBackend(url);
      if (ytdlpResult?.data) {
        mediaData = ytdlpResult.data;
      } else if (ytdlpResult?.error) {
        nativeError = new Error(sanitizeError(ytdlpResult.error));
        if (ytdlpResult.error.includes('restriction') || ytdlpResult.error.includes('Private')) {
          throw nativeError;
        }
      }
    }

    // Step 3: RapidAPI - fallback for YouTube, primary for TikTok/Twitter/Facebook/Instagram when backend down.
    if (!mediaData && process.env.RAPIDAPI_KEY) {
      try {
        const rapidData = await fetchFromRapidApi(url, platform);
        if (rapidData?.downloadOptions?.length) {
          mediaData = rapidData;
        }
      } catch (err) {
        // RapidAPI failed, continue to backend
      }
    }

    // Step 4: yt-dlp backend - handles TikTok, Twitter, etc. (not YouTube, already tried above)
    if (!mediaData && platform !== 'youtube') {
      const ytdlpResult = await fetchFromYtDlpBackend(url);
      if (ytdlpResult?.data) {
        mediaData = ytdlpResult.data;
      } else if (ytdlpResult?.error) {
        nativeError = new Error(sanitizeError(ytdlpResult.error));
        if (ytdlpResult.error.includes('restriction') || ytdlpResult.error.includes('Private')) {
          throw nativeError;
        }
      }
    }

    // Step 4: Native platform scrapers - last resort
    if (!mediaData) {
      try {
        switch (platform) {
          case 'instagram':
            mediaData = await getInstagramMedia(url, Boolean(ig));
            break;
          case 'facebook':
            mediaData = await getFacebookMedia(url);
            break;
          case 'pinterest':
            mediaData = await getPinterestMedia(url);
            break;
          case 'youtube':
            mediaData = await getYouTubeMedia(url);
            break;
          default:
            throw new Error(`Platform '${platform}' is not supported.`);
        }
      } catch (err) {
        if (!nativeError) nativeError = new Error(sanitizeError(err.message));
        console.warn(`Native extraction failed for ${platform}:`, err.message);
      }
    }

    if (!mediaData || !prepareDownloads(mediaData, platform).downloadOptions.length) {
      throw nativeError || new Error('No downloadable media found. Check that the link is public.');
    }

    return sendJson(200, {
      success: true,
      data: mediaData
    });
  } catch (err) {
    console.error(`Error resolving media for ${platform}:`, err);
    return sendJson(500, {
      success: false,
      platform: platform,
      error: sanitizeError(err.message) || 'Failed to process video link. Please make sure the video is public and try again.'
    });
  }
}
