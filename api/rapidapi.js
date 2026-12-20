/**
 * RapidAPI Social Media Downloader Integration
 * Engines:
 *  - Instagram: instagram-reels-downloader-api.p.rapidapi.com
 *  - YouTube/Facebook/TikTok/All-In-One: social-download-all-in-one.p.rapidapi.com
 * Includes in-memory response cache to preserve API quota.
 */

const memoryCache = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour in-memory cache

function mediaOption(m, idx) {
  const suffix = m.url?.split(/[?#]/)[0].match(/\.(mp3|mp4|m4a|aac|opus|ogg|flac|wav|webm|jpg|png|webp)$/i)?.[1];
  const ext = (m.extension || m.ext || suffix || '').toLowerCase().replace(/^\./, '');
  const audio = m.type === 'audio' || /^(audio only|original audio|audio track|mp3 audio)/i.test(m.label) || /^(m4a|mp3|ogg|opus|aac|wav|flac|weba)$/.test(ext);
  const image = m.type === 'image' || /^(png|jpg|jpeg|webp)$/.test(ext);
  return {
    type: audio ? 'audio' : image ? 'image' : 'video',
    label: audio ? 'Audio Only' : image ? 'Image' : m.label || m.quality || 'Video ' + (idx + 1),
    quality: m.quality || m.resolution,
    hasAudio: m.hasAudio ?? m.has_audio,
    language: m.language || m.lang,
    format: audio && ext === 'mp4' ? 'm4a' : ext || (audio ? 'audio' : image ? 'jpg' : 'mp4'),
    url: m.url,
    sizeEstimate: m.formattedSize
  };
}

function cacheMedia(key, result) {
  let expires = Date.now() + CACHE_TTL_MS;
  result.downloadOptions = result.downloadOptions.filter(option => {
    if (!/^https?:\/\//i.test(option.url) || !URL.canParse(option.url)) return false;
    const until = Number(new URL(option.url).searchParams.get('expire')) * 1000;
    if (until && until <= Date.now()) return false;
    if (until) expires = Math.min(expires, until - 60000);
    return true;
  });
  if (!result.downloadOptions.length) return null;
  result.videoUrl = result.downloadOptions.find(o => o.type === 'video')?.url || null;
  // Only cache raw provider results. A fallback processor is selected per request.
  if (memoryCache.size >= 100) memoryCache.delete(memoryCache.keys().next().value);
  memoryCache.set(key, {data: structuredClone(result), expires});
  return result;
}

export async function fetchFromRapidApi(url, platform = 'video', refresh = false) {
  const apiKey = process.env.RAPIDAPI_KEY;

  if (!apiKey) {
    return null;
  }

  // 1. Check in-memory cache to save quota
  const cacheKey = `${platform}:${url}`;
  const cached = memoryCache.get(cacheKey);
  if (!refresh && cached && Date.now() < cached.expires) {
    return structuredClone(cached.data);
  }

  try {
    // ----------------------------------------------------
    // Platform A: Dedicated Instagram Reels & Posts
    // ----------------------------------------------------
    if (platform === 'instagram') {
      const igHost = 'instagram-reels-downloader-api.p.rapidapi.com';
      // Clean Instagram URL to remove tracking parameters (?igsh=..., /share/reel/...)
      const scMatch = url.match(/(?:reel|reels|p|share\/reel)\/([A-Za-z0-9_-]+)/i);
      const cleanUrl = scMatch && !url.includes('/p/') ? `https://www.instagram.com/reel/${scMatch[1]}/` : url;
      const igEndpoint = `https://${igHost}/download?url=${encodeURIComponent(cleanUrl)}`;

      const res = await fetch(igEndpoint, {
        method: 'GET',
        signal: AbortSignal.timeout(12000),
        headers: {
          'x-rapidapi-host': igHost,
          'x-rapidapi-key': apiKey
        }
      });

      if (!res.ok) {
        console.warn('Instagram RapidAPI response not ok:', res.status);
        return null;
      }

      const json = await res.json();
      if (!json.success || !json.data) {
        console.warn('Instagram RapidAPI unsuccessful:', json.message);
        return null;
      }

      const reel = json.data;
      const medias = reel.medias || [];

      if (!medias.length) {
        return null;
      }

      const result = {
        id: reel.shortcode || 'instagram_media',
        title: (reel.title || 'Instagram Reel').replace(/#\S+/g, '').trim().substring(0, 100) || 'Instagram Reel',
        author: reel.author || 'Instagram Creator',
        thumbnail: reel.thumbnail || '',
        duration: null,
        platform: 'instagram',
        downloadOptions: medias.map(mediaOption)
      };

      return cacheMedia(cacheKey, result);
    }

    // ----------------------------------------------------
    // Platform B: YouTube, Facebook, TikTok (All-in-One)
    // ----------------------------------------------------
    const allHost = process.env.RAPIDAPI_HOST || 'social-download-all-in-one.p.rapidapi.com';
    const res = await fetch(`https://${allHost}/v1/social/autolink`, {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: {
        'Content-Type': 'application/json',
        'x-rapidapi-host': allHost,
        'x-rapidapi-key': apiKey
      },
      body: JSON.stringify({ url })
    });

    if (!res.ok) {
      return null;
    }

    const payload = await res.json();
    const data = Array.isArray(payload.data?.medias) ? payload.data : payload;
    if (payload.error || payload.success === false || data.error || !Array.isArray(data.medias) || data.medias.length === 0) {
      return null;
    }


    const result = {
      id: data.id || 'media',
      title: data.title || `${platform.charAt(0).toUpperCase() + platform.slice(1)} Video`,
      author: data.author || data.unique_id || 'Creator',
      thumbnail: data.thumbnail || '',
      duration: data.duration || null,
      platform: platform,
      downloadOptions: data.medias.map(mediaOption)
    };

    return cacheMedia(cacheKey, result);
  } catch (err) {
    console.error('RapidAPI Fetch error:', err.message);
    return null;
  }
}
