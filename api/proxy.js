/**
 * Download Streaming Proxy
 * Bypasses CORS and sets Content-Disposition: attachment to force direct native browser download
 */
import { Readable } from 'stream';

function safeRedirect(res, targetUrl) {
  if (typeof res.redirect === 'function') {
    return res.redirect(302, targetUrl);
  }
  res.writeHead(302, { Location: targetUrl });
  return res.end();
}

export default async function handler(req, res) {
  // Support CORS preflight
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status ? res.status(200).end() : res.end();
  }

  const { url, filename } = req.query || {};

  if (!url) {
    if (typeof res.status === 'function') {
      return res.status(400).json({ error: 'Missing media URL parameter' });
    }
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Missing media URL parameter' }));
  }

  try {
    const targetUrl = url;
    const downloadFilename = filename || 'media.mp4';
    // req.query is already decoded. Decoding twice corrupts signed CDN URLs.
    const ext = downloadFilename.split('.').pop().toLowerCase();
    const audioMime = {
      mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', opus: 'audio/ogg',
      ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', weba: 'audio/webm',
      webm: downloadFilename.includes('_audio') ? 'audio/webm' : null
    }[ext];
    const isAudio = Boolean(audioMime);

    let referer = 'https://www.instagram.com/';
    if (targetUrl.includes('googlevideo.com') || targetUrl.includes('youtube.com')) {
      referer = 'https://www.youtube.com/';
    } else if (targetUrl.includes('fbcdn.net') || targetUrl.includes('facebook.com')) {
      referer = 'https://www.facebook.com/';
    } else if (targetUrl.includes('pinimg.com') || targetUrl.includes('pinterest.com')) {
      referer = 'https://www.pinterest.com/';
    } else if (new URL(targetUrl).hostname === 'video.twimg.com') {
      referer = 'https://x.com/';
    }

    const mediaRes = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': referer,
        'Origin': referer.replace(/\/+$/, ''),
        'Sec-Fetch-Dest': isAudio ? 'audio' : 'video',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Site': 'cross-site'
      }
    });

    if (isAudio && (!mediaRes.ok || !mediaRes.body)) {
      await mediaRes.body?.cancel();
      return res.status(502).json({ detail: 'The audio host refused the download. Try a fresh extraction.' });
    }
    if (!mediaRes.ok) {
      // If direct proxy fetch fails (e.g. strict hotlink protection), redirect user directly to target
      return safeRedirect(res, targetUrl);
    }

    const upstreamType = mediaRes.headers.get('content-type');
    if (isAudio && /^(text\/|application\/json)/i.test(upstreamType)) {
      await mediaRes.body?.cancel();
      return res.status(502).json({ detail: 'The audio link expired. Extract the link again.' });
    }
    const contentType = audioMime || upstreamType || 'application/octet-stream';
    const contentLength = mediaRes.headers.get('content-length');

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename.replace(/[^a-zA-Z0-9_.-]/g, '_')}"`);
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }

    // Pipe response stream directly to client
    if (mediaRes.body) {
      if (typeof Readable.fromWeb === 'function') {
        const stream = Readable.fromWeb(mediaRes.body);
        stream.pipe(res);
      } else {
        const buffer = await mediaRes.arrayBuffer();
        res.end(Buffer.from(buffer));
      }
    } else {
      safeRedirect(res, targetUrl);
    }
  } catch (err) {
    console.error('Proxy download error:', err.name);
    if (filename?.includes('_audio')) return res.status(502).json({ detail: 'The audio service is unavailable.' });
    try {
      return safeRedirect(res, url);
    } catch (e) {
      if (typeof res.status === 'function') {
        return res.status(500).json({ error: 'Failed to stream media download' });
      }
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: 'Failed to stream media download' }));
    }
  }
}
