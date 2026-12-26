/**
 * Instagram Reels & Media Extractor
 * Extracts authentic video streams from public Instagram Reels & Posts
 */

function isInstagramHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return /(^|\.)instagram\.com$|^ig\.me$/.test(host);
}

function isInstagramMediaCdn(url) {
  return /^https:\/\/(?!static\.)[^/]*\.(?:cdninstagram\.com|fbcdn\.net)\//i.test(url || '');
}

export function normalizeInstagramUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || !isInstagramHost(parsed.hostname)) return url;
    if (parsed.hostname.toLowerCase() === 'm.instagram.com') {
      parsed.hostname = 'www.instagram.com';
    }
    // Strip _{userId} suffix that Instagram occasionally appends to story IDs.
    parsed.pathname = parsed.pathname.replace(
      /^(\/stories\/(?!highlights\/)[\w.]+\/\d+)_\d+(?=\/|$)/i,
      '$1'
    );
    return parsed.href;
  } catch {
    return url;
  }
}

export async function resolveInstagramUrl(url) {
  let current = normalizeInstagramUrl(url);
  try {
    const start = new URL(current);
    const isShort = start.hostname.toLowerCase().endsWith('ig.me')
      || /^\/(?:share|s)(?:\/|$)/i.test(start.pathname);
    if (!isShort) return current;
  } catch {
    return current;
  }

  for (let hop = 0; hop < 4; hop++) {
    let target = null;
    for (const method of ['HEAD', 'GET']) {
      try {
        const res = await fetch(current, {
          method,
          redirect: 'manual',
          signal: AbortSignal.timeout(4000),
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
          }
        });
        await res.body?.cancel();
        const location = res.headers.get('location');
        if (location && res.status >= 300 && res.status < 400) {
          target = new URL(location, current).href;
          break;
        }
        if (method === 'HEAD' && [400, 403, 405].includes(res.status)) continue;
        return current;
      } catch {
        if (method === 'HEAD') continue;
        return current;
      }
    }
    if (!target) return current;
    let parsedTarget;
    try {
      parsedTarget = new URL(target);
    } catch {
      return current;
    }
    if (!/^https?:$/.test(parsedTarget.protocol) || !isInstagramHost(parsedTarget.hostname)) {
      return current;
    }
    current = normalizeInstagramUrl(parsedTarget.href);
    const stillShort = parsedTarget.hostname.toLowerCase().endsWith('ig.me')
      || /^\/(?:share|s)(?:\/|$)/i.test(parsedTarget.pathname);
    if (!stillShort) return current;
  }
  return current;
}

export function instagramLink(url) {
  try {
    const parsed = new URL(normalizeInstagramUrl(url));
    const host = parsed.hostname.toLowerCase();
    if (!isInstagramHost(host) || !/^https?:$/.test(parsed.protocol)) return null;
    const path = parsed.pathname.replace(/\/+$/, '');
    // Share links (/share/..., /s/...) carry redirect tokens, not media shortcodes.
    if (/^\/(?:share|s)(?:\/|$)/i.test(path) || host.endsWith('ig.me')) {
      const storyParam = parsed.searchParams.get('story_media_id');
      if (storyParam && /^\d+/.test(storyParam)) {
        return { kind: 'story', id: storyParam.match(/^(\d+)/)[1], username: '' };
      }
      return null;
    }
    // Story: /stories/username/123456789 (optional _userId suffix or trailing slash)
    const story = path.match(/^\/stories\/(?!highlights\/)([\w.]+)\/(\d+)(?:_\d+)?(\/\d+)?$/i);
    if (story) return { kind: 'story', id: story[2], username: story[1] };
    // Story link with ?story_media_id=... query parameter
    const storyBase = path.match(/^\/stories\/(?!highlights\/)([\w.]+)$/i);
    const storyParam = parsed.searchParams.get('story_media_id');
    if (storyBase && storyParam && /^\d+/.test(storyParam)) {
      return { kind: 'story', id: storyParam.match(/^(\d+)/)[1], username: storyBase[1] };
    }
    // Post/reel: /p/xxx, /reel/xxx, /reels/xxx, /tv/xxx, optionally /username/ prefix
    const post = path.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)(\/\d+)?$/i);
    if (post) return { kind: post[1] === 'p' ? 'post' : 'reel', id: post[2] };
  } catch {}
  return null;
}

function photoOption(url, quality = 'Original') {
  const format = url.split('?')[0].match(/\.(png|webp|jpeg|jpg|avif)$/i)?.[1]?.toLowerCase() || 'jpg';
  return { type: 'image', label: 'Photo', format, quality, url: cleanCdnUrl(url) };
}

export function instagramItems(item, link) {
  if (!item || item.user?.is_private || item.audience === 'besties') return null;
  if (link.kind === 'story' && ((link.username && item.user?.username && item.user.username.toLowerCase() !== link.username.toLowerCase())
      || (item.expiring_at && item.expiring_at * 1000 < Date.now()))) return null;
  const author = item.user?.username || link.username || 'Instagram';
  const title = item.caption?.text?.slice(0, 160) || (link.kind === 'story' ? 'Instagram Story' : 'Instagram post');
  const entries = item.carousel_media?.length ? item.carousel_media : [item];
  const items = entries.flatMap((entry, idx) => {
    const photo = [...(entry.image_versions2?.candidates || [])].filter(i => i.url)
      .sort((a, b) => (b.width || 0) - (a.width || 0))[0];
    const videos = (entry.video_versions || []).filter(v => v.url);
    if (!videos.length && (!photo || entry.media_type === 2)) return [];
    const downloadOptions = videos.map(v => ({
      type: 'video', label: v.height ? v.height + 'p Video' : 'Video',
      quality: v.height ? v.height + 'p' : 'Original', format: 'mp4',
      hasAudio: entry.has_audio, url: cleanCdnUrl(v.url)
    }));
    if (!videos.length) {
      downloadOptions.push(photoOption(photo.url, photo.width && photo.height ? photo.width + ' × ' + photo.height : 'Original'));
    }
    return [{
      platform: 'instagram', id: entries.length > 1 ? link.id + '_' + (idx + 1) : link.id,
      title, author, thumbnail: cleanCdnUrl(photo?.url), videoUrl: cleanCdnUrl(videos[0]?.url),
      duration: entry.video_duration, downloadOptions
    }];
  });
  if (!items.length) return null;
  return items.length === 1 ? items[0] : { ...items[0], id: link.id, items };
}

function cleanCdnUrl(rawUrl) {
  if (!rawUrl) return null;
  return rawUrl
    .replace(/\\u0026/g, '&')
    .replace(/\\/g, '')
    .replace(/&amp;/g, '&');
}

// Strategy 1: Instagram Embed Page Parser
async function extractViaEmbed(shortcode, allowPhoto) {
  const userAgents = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'
  ];

  for (const ua of userAgents) {
    try {
      const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
      const response = await fetch(embedUrl, {
        signal: AbortSignal.timeout(5000),
        headers: {
          'User-Agent': ua,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Sec-Fetch-Mode': 'navigate'
        }
      });

      if (!response.ok) continue;

      const html = await response.text();

      let videoUrl = null;
      let thumbnailUrl = null;
      let caption = 'Instagram Reel';
      let author = 'Instagram Creator';

      // 1. Match video_url in JSON
      const videoMatch = html.match(/"video_url"\s*:\s*"([^"]+)"/i) || 
                         html.match(/\\"video_url\\"\s*:\s*\\"([^\\"]+)\\"/i);
      if (videoMatch && videoMatch[1]) {
        videoUrl = cleanCdnUrl(videoMatch[1]);
      }

      // 2. Match cdninstagram or fbcdn MP4 links in script bundles
      if (!videoUrl) {
        const cdnMatch = html.match(/(https:\/\/[^"'\s\\]*?\.cdninstagram\.com\/[^"'\s\\]*?\.mp4[^"'\s\\]*)/i) ||
                         html.match(/(https:\/\/[^"'\s\\]*?\.fbcdn\.net\/[^"'\s\\]*?\.mp4[^"'\s\\]*)/i);
        if (cdnMatch && cdnMatch[1]) {
          videoUrl = cleanCdnUrl(cdnMatch[1]);
        }
      }

      // 3. Match <video src="..."> tag
      if (!videoUrl) {
        const videoTagMatch = html.match(/<video[^>]+src=["']([^"']+)["']/i);
        if (videoTagMatch && videoTagMatch[1]) {
          videoUrl = cleanCdnUrl(videoTagMatch[1]);
        }
      }

      // 4. Extract display/thumbnail URL
      const imgMatch = html.match(/"display_url"\s*:\s*"([^"]+)"/i) || 
                       html.match(/\\"display_url\\"\s*:\s*\\"([^\\"]+)\\"/i) ||
                       html.match(/"thumbnail_src"\s*:\s*"([^"]+)"/i) ||
                       html.match(/<img[^>]+class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]+src=["']([^"']+)["']/i);
      if (imgMatch && imgMatch[1]) {
        const candidate = cleanCdnUrl(imgMatch[1]);
        if (isInstagramMediaCdn(candidate)) thumbnailUrl = candidate;
      }

      // 5. Extract Author & Caption
      const authorMatch = html.match(/class=["']UsernameText["'][^>]*>([^<]+)<\/span>/i) ||
                          html.match(/"author_name"\s*:\s*"([^"]+)"/i);
      if (authorMatch && authorMatch[1]) {
        author = authorMatch[1].trim();
      }

      const captionMatch = html.match(/class=["']Caption["'][^>]*>([\s\S]*?)<\/div>/i);
      if (captionMatch && captionMatch[1]) {
        caption = captionMatch[1].replace(/<[^>]+>/g, '').trim().substring(0, 160);
      }

      if (allowPhoto && !videoUrl && thumbnailUrl) {
        return { id: shortcode, platform: 'instagram', title: 'Instagram post', author,
          thumbnail: thumbnailUrl, videoUrl: null, downloadOptions: [photoOption(thumbnailUrl)] };
      }
      if (videoUrl) {
        return {
          platform: 'instagram',
          id: shortcode,
          title: caption || `Instagram Reel by ${author}`,
          author: author,
          thumbnail: thumbnailUrl,
          videoUrl: videoUrl,
          downloadOptions: [
            {
              label: 'Video',
              quality: 'Original',
              format: 'mp4',
              url: videoUrl
            },
            ...(thumbnailUrl ? [{
              label: 'Cover Image (JPG)',
              quality: 'High Definition',
              format: 'jpg',
              url: thumbnailUrl
            }] : [])
          ]
        };
      }
    } catch (err) {
      // try next
    }
  }

  return null;
}

// Strategy 2: Instagram Public Page og:video scraper
async function extractViaPublicPage(shortcode, allowPhoto) {
  try {
    const pageUrl = 'https://www.instagram.com/' + (allowPhoto ? 'p/' : 'reel/') + shortcode + '/';
    const res = await fetch(pageUrl, {
      signal: AbortSignal.timeout(5000),
      headers: {
        'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    if (!res.ok) return null;

    const html = await res.text();
    if (/<title>\s*(?:Login\s*[•·-]\s*)?Instagram\s*<\/title>/i.test(html) && !/property=["']og:video/i.test(html)) {
      return null;
    }
    const ogVideo = html.match(/<meta property=["']og:video["'] content=["']([^"']+)["']/i) ||
                    html.match(/<meta property=["']og:video:secure_url["'] content=["']([^"']+)["']/i);
    const ogImage = html.match(/<meta property=["']og:image["'] content=["']([^"']+)["']/i);
    const ogTitle = html.match(/<meta property=["']og:title["'] content=["']([^"']+)["']/i);

    const candidateImg = ogImage ? cleanCdnUrl(ogImage[1]) : null;
    if (allowPhoto && !ogVideo && isInstagramMediaCdn(candidateImg)) {
      return { id: shortcode, platform: 'instagram', title: ogTitle?.[1]?.replace(/ \| Instagram.*$/i, '').trim() || 'Instagram post',
        author: 'Instagram', thumbnail: candidateImg, videoUrl: null, downloadOptions: [photoOption(candidateImg)] };
    }
    if (ogVideo && ogVideo[1]) {
      const videoUrl = cleanCdnUrl(ogVideo[1]);
      const thumbUrl = ogImage ? cleanCdnUrl(ogImage[1]) : null;
      return {
        platform: 'instagram',
        id: shortcode,
        title: ogTitle ? ogTitle[1].replace(/ \| Instagram.*$/i, '').trim() : `Instagram Reel (${shortcode})`,
        author: 'Instagram Creator',
        thumbnail: thumbUrl,
        videoUrl: videoUrl,
        downloadOptions: [
          {
            label: 'Video',
            quality: 'Original',
            format: 'mp4',
            url: videoUrl
          },
          ...(thumbUrl ? [{
            label: 'Cover Image (JPG)',
            quality: 'High Definition',
            format: 'jpg',
            url: thumbUrl
          }] : [])
        ]
      };
    }
  } catch (e) {
    // ignore
  }
  return null;
}

function shortcodeToMediaId(shortcode) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let id = BigInt(0);
  for (let i = 0; i < shortcode.length; i++) {
    const char = shortcode[i];
    const index = alphabet.indexOf(char);
    if (index === -1) return null;
    id = id * BigInt(64) + BigInt(index);
  }
  return id.toString();
}

const COOKIE_ATTRS = new Set(['path', 'domain', 'expires', 'max-age', 'samesite', 'httponly', 'secure', 'priority', 'partitioned']);

function cleanCookieField(val) {
  return String(val || '').replace(/[\r\n\t\x00]+/g, '').trim();
}

export function buildInstagramCookieHeader(rawCookie) {
  let raw = String(rawCookie || '').trim();
  if (!raw) return '';
  if (!raw.includes('\t') && (/\\t(?:TRUE|FALSE)\\t/i.test(raw) || (raw.startsWith('# Netscape') && raw.includes('\\n')))) {
    raw = raw.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  const pairs = new Map();
  const isInstagramDomain = domain => {
    const host = cleanCookieField(domain).replace(/^\.+/, '').toLowerCase();
    return host === 'instagram.com' || host.endsWith('.instagram.com');
  };

  if (raw.startsWith('# Netscape') || raw.startsWith('#HttpOnly_') || /\t(?:TRUE|FALSE)\t/i.test(raw)) {
    for (let line of raw.split(/\r?\n/)) {
      if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length);
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('$')) continue;
      const parts = trimmed.split('\t');
      if (parts.length < 7 || !isInstagramDomain(parts[0])) continue;
      const name = cleanCookieField(parts[5]);
      const value = cleanCookieField(parts[6]);
      if (name && value) pairs.set(name, value);
    }
  } else if (raw.startsWith('[') && raw.endsWith(']')) {
    try {
      const items = JSON.parse(raw);
      if (Array.isArray(items)) {
        for (const item of items) {
          if (!item || (item.domain && !isInstagramDomain(item.domain))) continue;
          const name = cleanCookieField(item.name);
          const value = cleanCookieField(item.value).replace(/^["']|["';\s]+$/g, '');
          if (name && value) pairs.set(name, value);
        }
      }
    } catch {
      return '';
    }
  } else if (raw.includes('=')) {
    for (const part of raw.split(/[;\r\n]+/)) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = cleanCookieField(part.slice(0, idx));
      const value = cleanCookieField(part.slice(idx + 1)).replace(/^["']|["';\s]+$/g, '');
      if (name && value && !COOKIE_ATTRS.has(name.toLowerCase())) pairs.set(name, value);
    }
  } else if (!/[\s\\]/.test(raw) && raw.length > 10) {
    const token = cleanCookieField(raw).replace(/^["']|["';\s]+$/g, '');
    if (token) pairs.set('sessionid', token);
  }

  return [...pairs.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

// Strategy 3: Instagram Mobile / Internal API
export async function extractViaMobileApi(link) {
  const mediaId = link.kind === 'story' ? link.id : shortcodeToMediaId(link.id);
  if (!mediaId) return null;

  const endpoints = [
    `https://i.instagram.com/api/v1/media/${mediaId}/info/`,
    `https://www.instagram.com/api/v1/media/${mediaId}/info/`
  ];

  const cookieHeader = buildInstagramCookieHeader(process.env.INSTAGRAM_COOKIE || process.env.INSTAGRAM_SESSIONID || '');
  const csrfMatch = cookieHeader.match(/(?:^|;\s*)csrftoken=([^;]+)/i);

  for (const ep of endpoints) {
    try {
      const headers = {
        'User-Agent': 'Instagram 275.0.0.27.98 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; cheetah; cheetah; en_US; 458649479)',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'X-IG-App-ID': '936619743392459',
        'X-IG-WWW-Claim': '0',
        'Referer': 'https://www.instagram.com/',
        'Origin': 'https://www.instagram.com',
        'Sec-Fetch-Site': 'same-site',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty'
      };
      if (cookieHeader) {
        headers['Cookie'] = cookieHeader;
      }
      if (csrfMatch?.[1]) {
        headers['X-CSRFToken'] = csrfMatch[1];
      }

      const res = await fetch(ep, { headers, signal: AbortSignal.timeout(4500) });
      if (!res.ok) continue;

      const data = await res.json();
      const item = data?.items?.[0];
      if (!item) continue;

      const result = instagramItems(item, link);
      if (result) return result;
    } catch (e) {
      // ignore and try next strategy
    }
  }
  return null;
}

export async function getInstagramMedia(url, skipMobile = false) {
  const resolvedUrl = await resolveInstagramUrl(url);
  const link = instagramLink(resolvedUrl);
  if (!link) throw new Error('Paste a direct link to an Instagram post, Reel or Story.');
  if (!skipMobile) {
    const result = await extractViaMobileApi(link);
    if (result) return result;
  }
  if (link.kind === 'story') {
    throw new Error('This Story may have expired or require sign-in. Try a current public Story link.');
  }
  const post = link.kind === 'post';
  const result = await Promise.any([
    extractViaEmbed(link.id, post).then(r => r || Promise.reject(new Error('empty'))),
    extractViaPublicPage(link.id, post).then(r => r || Promise.reject(new Error('empty')))
  ]).catch(() => null);
  if (result) return result;
  throw new Error('Instagram could not provide media for this link. Check that the post is public.');
}

export default async function handler(req, res) {
  const url = req.query?.url || req.body?.url;
  if (!url) {
    return res.status(400).json({ error: 'URL parameter is required' });
  }

  try {
    const data = await getInstagramMedia(url);
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to fetch Instagram Reel' });
  }
}
