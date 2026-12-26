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

function cacheMedia(key, result, skipCache = false) {
  let expires = Date.now() + CACHE_TTL_MS;
  result.downloadOptions = result.downloadOptions.filter(option => {
    if (!/^https?:\/\//i.test(option.url) || !URL.canParse(option.url)) return false;
    const params = new URL(option.url).searchParams;
    const until = Number(params.get('expire')) * 1000;
    if (until && until <= Date.now()) return false;
    if (until) expires = Math.min(expires, until - 60000);
    const oeHex = params.get('oe');
    if (oeHex && /^[0-9a-f]+$/i.test(oeHex)) {
      const oeMs = parseInt(oeHex, 16) * 1000;
      if (oeMs && oeMs <= Date.now()) return false;
      if (oeMs) expires = Math.min(expires, oeMs - 60000);
    }
    return true;
  });
  if (!result.downloadOptions.length) return null;
  result.videoUrl = result.downloadOptions.find(o => o.type === 'video')?.url || null;
  if (skipCache || expires <= Date.now() + 1000) return result;
  // Only cache raw provider results. A fallback processor is selected per request.
  if (memoryCache.size >= 100) memoryCache.delete(memoryCache.keys().next().value);
  memoryCache.set(key, {data: structuredClone(result), expires});
  return result;
}

function normalizeRapidInstagramUrl(url) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, '');
    if (/^\/(?:share|s)(?:\/|$)/i.test(path) || /\/stories\//i.test(path)) return url;
    const post = path.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)(?:\/\d+)?$/i);
    if (post) {
      const kind = post[1].toLowerCase() === 'p' ? 'p' : post[1].toLowerCase() === 'tv' ? 'tv' : 'reel';
      return `https://www.instagram.com/${kind}/${post[2]}/`;
    }
  } catch {}
  return url;
}

function extractInstagramRapidMedias(data) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.medias) && data.medias.length) return data.medias;
  const collected = [];
  if (Array.isArray(data.carousel_media)) {
    for (const item of data.carousel_media) {
      if (item?.video_url) collected.push({ type: 'video', url: item.video_url, ext: 'mp4' });
      else if (item?.display_url || item?.image_url || item?.url) {
        collected.push({ type: 'image', url: item.display_url || item.image_url || item.url, ext: 'jpg' });
      }
    }
  }
  if (!collected.length && (data.video_url || data.download_url)) {
    collected.push({ type: 'video', url: data.video_url || data.download_url, ext: 'mp4' });
  }
  if (!collected.length && (data.display_url || data.image_url)) {
    collected.push({ type: 'image', url: data.display_url || data.image_url, ext: 'jpg' });
  }
  return collected;
}

export async function fetchFromRapidApi(url, platform = 'video', refresh = false) {
  const apiKey = process.env.RAPIDAPI_KEY;

  if (!apiKey) {
    return null;
  }

  const isStory = platform === 'instagram' && /\/stories\//i.test(url);
  const isPost = platform === 'instagram' && /\/p\/[\w-]+/i.test(url);

  // 1. Check in-memory cache to save quota (skip ephemeral Stories)
  const cacheKey = `${platform}:${url}`;
  const cached = !isStory ? memoryCache.get(cacheKey) : null;
  if (!refresh && cached && Date.now() < cached.expires) {
    return structuredClone(cached.data);
  }

  try {
    // ----------------------------------------------------
    // Platform A: Dedicated Instagram Reels & Posts
    // Stories go straight to the All-in-One host; /p/ posts fall back to it.
    // ----------------------------------------------------
    if (platform === 'instagram' && !isStory) {
      const igHost = 'instagram-reels-downloader-api.p.rapidapi.com';
      const cleanUrl = normalizeRapidInstagramUrl(url);
      const igEndpoint = `https://${igHost}/download?url=${encodeURIComponent(cleanUrl)}`;

      const res = await fetch(igEndpoint, {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
        headers: {
          'x-rapidapi-host': igHost,
          'x-rapidapi-key': apiKey
        }
      });

      if (res.ok) {
        const json = await res.json();
        const reel = json?.data;
        const medias = json?.success ? extractInstagramRapidMedias(reel) : [];
        if (medias.length) {
          const result = {
            id: reel.shortcode || 'instagram_media',
            title: (reel.title || 'Instagram Reel').replace(/#\S+/g, '').trim().substring(0, 100) || 'Instagram Reel',
            author: reel.author || 'Instagram Creator',
            thumbnail: reel.thumbnail || '',
            duration: null,
            platform: 'instagram',
            downloadOptions: medias.map(mediaOption)
          };
          const cachedResult = cacheMedia(cacheKey, result);
          if (cachedResult) return cachedResult;
        }
      } else {
        console.warn('Instagram RapidAPI response not ok:', res.status);
      }

      if (!isPost) {
        return null;
      }
    }

    // ----------------------------------------------------
    // Platform B: YouTube, Facebook, TikTok, IG Stories & Post fallback (All-in-One)
    // ----------------------------------------------------
    const allHost = process.env.RAPIDAPI_HOST || 'social-download-all-in-one.p.rapidapi.com';
    const res = await fetch(`https://${allHost}/v1/social/autolink`, {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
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

    return cacheMedia(cacheKey, result, isStory);
  } catch (err) {
    console.error('RapidAPI Fetch error:', err.message);
    return null;
  }
}
