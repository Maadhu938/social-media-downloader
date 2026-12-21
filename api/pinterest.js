/**
 * Pinterest Video & Image Extractor
 * Supports: Pins, Idea Pins, Video Pins, pin.it short links
 */

// Extract final Pinterest URL if shortened (pin.it)
async function resolvePinterestUrl(url) {
  if (url.includes('pin.it')) {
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

export async function getPinterestMedia(url) {
  const resolvedUrl = await resolvePinterestUrl(url);

  const response = await fetch(resolvedUrl, {
    signal: AbortSignal.timeout(6000),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': 'https://www.pinterest.com/'
    }
  });

  if (!response.ok) {
    throw new Error(`Failed to load Pinterest page: ${response.status}`);
  }

  const html = await response.text();

  // 1. Extract metadata
  let title = 'Pinterest Video';
  let author = 'Pinterest Creator';
  let thumbnailUrl = null;
  let videoUrl = null;

  // Title extraction
  const titleMatch = html.match(/<meta property=["']og:title["'] content=["']([^"']+)["']/i) ||
                     html.match(/<title>([^<]+)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    title = titleMatch[1].replace(/ \| Pinterest.*$/i, '').trim();
  }

  // Image extraction
  const imageMatch = html.match(/<meta property=["']og:image["'] content=["']([^"']+)["']/i) ||
                     html.match(/<meta name=["']twitter:image:src["'] content=["']([^"']+)["']/i);
  if (imageMatch && imageMatch[1]) {
    thumbnailUrl = imageMatch[1];
  }

  // Video extraction from og:video
  const ogVideoMatch = html.match(/<meta property=["']og:video["'] content=["']([^"']+)["']/i) ||
                       html.match(/<meta property=["']og:video:secure_url["'] content=["']([^"']+)["']/i);
  if (ogVideoMatch && ogVideoMatch[1]) {
    videoUrl = ogVideoMatch[1];
  }

  // Video extraction from __PWS_DATA__ JSON
  if (!videoUrl) {
    const pwsMatch = html.match(/<script id=["']__PWS_DATA__["'][^>]*>([\s\S]*?)<\/script>/i) ||
                     html.match(/<script id=["']initial-state["'][^>]*>([\s\S]*?)<\/script>/i);
    if (pwsMatch && pwsMatch[1]) {
      try {
        const jsonStr = pwsMatch[1];
        // Search for highest quality video url in json
        const v720Match = jsonStr.match(/"url"\s*:\s*"(https:\/\/[^"]*?\.pinimg\.com\/videos\/[^"]*?720p[^"]*?\.mp4)"/i) ||
                          jsonStr.match(/"url"\s*:\s*"(https:\/\/[^"]*?\.pinimg\.com\/videos\/[^"]*?\.mp4)"/i) ||
                          jsonStr.match(/(https:\/\/v1\.pinimg\.com\/videos\/[a-zA-Z0-9_\-\/]+\.mp4)/i);
        if (v720Match && v720Match[1]) {
          videoUrl = v720Match[1].replace(/\\u0026/g, '&').replace(/\\/g, '');
        }
      } catch (err) {
        // ignore json parse error
      }
    }
  }

  // Also search raw regex for v1.pinimg.com video URL
  if (!videoUrl) {
    const rawVideoMatch = html.match(/(https:\/\/v[0-9]*\.pinimg\.com\/videos\/[^\s"'<>]+\.mp4)/i);
    if (rawVideoMatch && rawVideoMatch[1]) {
      videoUrl = rawVideoMatch[1];
    }
  }

  // Pin ID extraction
  const pinIdMatch = resolvedUrl.match(/pin\/([0-9]+)/i);
  const pinId = pinIdMatch ? pinIdMatch[1] : 'pinterest_pin';

  // If a video URL was found
  if (videoUrl) {
    return {
      platform: 'pinterest',
      id: pinId,
      title: title || 'Pinterest Video Pin',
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
        {
          label: 'Pin Image (JPG)',
          quality: 'Original High-Res',
          format: 'jpg',
          url: thumbnailUrl
        }
      ]
    };
  }

  // If it's an image pin without video
  if (thumbnailUrl) {
    return {
      platform: 'pinterest',
      id: pinId,
      title: title || 'Pinterest Image Pin',
      author: author,
      thumbnail: thumbnailUrl,
      videoUrl: null,
      isImagePin: true,
      downloadOptions: [
        {
          label: 'High-Res Pin Image',
          quality: 'Photo',
          format: 'jpg',
          url: thumbnailUrl
        }
      ]
    };
  }

  throw new Error('Could not find a public video in this Pinterest Pin. Please ensure the pin contains a video and is publicly viewable.');
}

export default async function handler(req, res) {
  const { url } = req.query || req.body || {};
  if (!url) {
    return res.status(400).json({ error: 'URL parameter is required' });
  }

  try {
    const data = await getPinterestMedia(url);
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to fetch Pinterest media' });
  }
}
