/**
 * Facebook Video & Reel Extractor
 * Supports: Facebook Reels, Watch, Page Videos, fb.watch, fb.com/share links
 */

// Resolve shortened Facebook URLs
async function resolveFacebookUrl(url) {
  if (url.includes('fb.watch') || url.includes('/share/')) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(4000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36'
        }
      });
      return res.url || url;
    } catch (e) {
      return url;
    }
  }
  return url;
}

// Clean and unescape JSON/URL strings
function cleanUrl(str) {
  if (!str) return null;
  return str.replace(/\\u00253A/g, ':')
            .replace(/\\u00252F/g, '/')
            .replace(/\\u0026/g, '&')
            .replace(/\\/g, '')
            .replace(/&amp;/g, '&');
}

export async function getFacebookMedia(url) {
  const resolvedUrl = await resolveFacebookUrl(url);

  // Fetch page with standard browser headers
  const response = await fetch(resolvedUrl, {
    signal: AbortSignal.timeout(6000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Mode': 'navigate'
    }
  });

  if (!response.ok) {
    throw new Error(`Failed to load Facebook page (${response.status})`);
  }

  const html = await response.text();

  let hdUrl = null;
  let sdUrl = null;
  let thumbnailUrl = null;
  let title = 'Facebook Video';
  let author = 'Facebook User';

  // 1. Extract HD video URL
  const hdMatch = html.match(/"playable_url_quality_hd"\s*:\s*"([^"]+)"/i) ||
                  html.match(/hd_src\s*:\s*"([^"]+)"/i) ||
                  html.match(/"browser_native_hd_url"\s*:\s*"([^"]+)"/i);
  if (hdMatch && hdMatch[1]) {
    hdUrl = cleanUrl(hdMatch[1]);
  }

  // 2. Extract SD video URL
  const sdMatch = html.match(/"playable_url"\s*:\s*"([^"]+)"/i) ||
                  html.match(/sd_src\s*:\s*"([^"]+)"/i) ||
                  html.match(/"browser_native_sd_url"\s*:\s*"([^"]+)"/i);
  if (sdMatch && sdMatch[1]) {
    sdUrl = cleanUrl(sdMatch[1]);
  }

  // 3. Fallback og:video tag
  if (!hdUrl && !sdUrl) {
    const ogVideoMatch = html.match(/<meta property=["']og:video["'] content=["']([^"']+)["']/i) ||
                         html.match(/<meta property=["']og:video:url["'] content=["']([^"']+)["']/i) ||
                         html.match(/<meta property=["']og:video:secure_url["'] content=["']([^"']+)["']/i);
    if (ogVideoMatch && ogVideoMatch[1]) {
      sdUrl = cleanUrl(ogVideoMatch[1]);
    }
  }

  // 4. Extract Thumbnail
  const thumbMatch = html.match(/<meta property=["']og:image["'] content=["']([^"']+)["']/i) ||
                     html.match(/"preferred_thumbnail"\s*:\s*{"image"\s*:\s*{"uri"\s*:\s*"([^"]+)"/i);
  if (thumbMatch && thumbMatch[1]) {
    thumbnailUrl = cleanUrl(thumbMatch[1]);
  }

  // 5. Extract Title / Caption
  const titleMatch = html.match(/<meta property=["']og:description["'] content=["']([^"']+)["']/i) ||
                     html.match(/<meta property=["']og:title["'] content=["']([^"']+)["']/i) ||
                     html.match(/<title>([^<]+)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    title = titleMatch[1].replace(/ \| Facebook.*$/i, '').trim().substring(0, 160);
  }

  const primaryVideo = hdUrl || sdUrl;

  if (primaryVideo) {
    const downloadOptions = [];
    if (hdUrl) {
      downloadOptions.push({
        label: 'HD Video',
        quality: 'HD',
        format: 'mp4',
        url: hdUrl
      });
    }
    if (sdUrl) {
      downloadOptions.push({
        label: 'SD Video',
        quality: 'SD',
        format: 'mp4',
        url: sdUrl
      });
    }
    if (thumbnailUrl) {
      downloadOptions.push({
        label: 'Cover Image (JPG)',
        quality: 'High Resolution',
        format: 'jpg',
        url: thumbnailUrl
      });
    }

    return {
      platform: 'facebook',
      id: Buffer.from(url).toString('base64').substring(0, 12),
      title: title || 'Facebook Video / Reel',
      author: author,
      thumbnail: thumbnailUrl || 'https://images.unsplash.com/photo-1546776310-eef45dd6d63c?w=800&q=80',
      videoUrl: primaryVideo,
      downloadOptions: downloadOptions
    };
  }

  throw new Error('Could not extract Facebook video. Please ensure the video is public (not restricted to friends or private groups).');
}

export default async function handler(req, res) {
  const { url } = req.query || req.body || {};
  if (!url) {
    return res.status(400).json({ error: 'URL parameter is required' });
  }

  try {
    const data = await getFacebookMedia(url);
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to fetch Facebook video' });
  }
}
