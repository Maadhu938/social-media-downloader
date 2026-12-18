/**
 * YouTube Video & Shorts Extractor
 * Extracts genuine direct streams via YouTube Innertube API and HTML player responses
 */

function extractYouTubeId(url) {
  try {
    const regExp = /(?:youtube\.com\/(?:watch\?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i;
    const match = url.match(regExp);
    return match ? match[1] : null;
  } catch (e) {
    return null;
  }
}

// Fetch official oEmbed metadata
async function getYouTubeMetadata(id) {
  try {
    const embedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`;
    const res = await fetch(embedUrl);
    if (res.ok) {
      return await res.json();
    }
  } catch (e) {
    // ignore
  }
  return {
    title: 'YouTube Video',
    author_name: 'YouTube Creator'
  };
}

// Strategy 1: YouTube Innertube API (Android & Embedded TV Clients)
async function extractViaInnertube(videoId) {
  const clients = [
    {
      clientName: 'ANDROID',
      clientVersion: '19.09.37',
      androidSdkVersion: 30,
      hl: 'en',
      gl: 'US'
    },
    {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      clientScreen: 'EMBED',
      hl: 'en',
      gl: 'US'
    },
    {
      clientName: 'IOS',
      clientVersion: '19.09.1',
      deviceModel: 'iPhone14,3',
      hl: 'en',
      gl: 'US'
    }
  ];

  for (const client of clients) {
    try {
      const res = await fetch('https://www.youtube.com/youtubei/v1/player', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip'
        },
        body: JSON.stringify({
          videoId: videoId,
          context: {
            client: client
          }
        })
      });

      if (!res.ok) continue;

      const data = await res.json();
      const streamingData = data.streamingData;
      if (!streamingData) continue;

      const formats = [
        ...(streamingData.formats || []),
        ...(streamingData.adaptiveFormats || [])
      ];

      // Filter formats with direct URLs
      const directStreams = formats.filter(f => f && f.url);
      if (directStreams.length > 0) {
        return {
          title: data.videoDetails?.title,
          author: data.videoDetails?.author,
          thumbnail: data.videoDetails?.thumbnail?.thumbnails?.slice(-1)[0]?.url,
          streams: directStreams
        };
      }
    } catch (err) {
      // try next client
    }
  }
  return null;
}

// Strategy 2: Extract from YouTube Watch Page
async function extractViaWatchPage(videoId) {
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      }
    });

    if (!res.ok) return null;

    const html = await res.text();
    const match = html.match(/ytInitialPlayerResponse\s*=\s*({.+?});(?:\s*var\s+meta|<\/script)/s) ||
                  html.match(/ytInitialPlayerResponse\s*=\s*({.+?});/);

    if (match && match[1]) {
      const playerResponse = JSON.parse(match[1]);
      const streamingData = playerResponse.streamingData;
      if (streamingData) {
        const formats = [
          ...(streamingData.formats || []),
          ...(streamingData.adaptiveFormats || [])
        ];
        const directStreams = formats.filter(f => f && f.url);
        if (directStreams.length > 0) {
          return {
            title: playerResponse.videoDetails?.title,
            author: playerResponse.videoDetails?.author,
            thumbnail: playerResponse.videoDetails?.thumbnail?.thumbnails?.slice(-1)[0]?.url,
            streams: directStreams
          };
        }
      }
    }
  } catch (err) {
    // ignore
  }
  return null;
}

export async function getYouTubeMedia(url) {
  const videoId = extractYouTubeId(url);
  if (!videoId) {
    throw new Error('Invalid YouTube link. Please provide a valid YouTube Video or Shorts URL.');
  }

  const meta = await getYouTubeMetadata(videoId);
  const highResThumb = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`;

  // 1. Try Innertube API
  let result = await extractViaInnertube(videoId);

  // 2. Try Watch Page
  if (!result) {
    result = await extractViaWatchPage(videoId);
  }

  if (!result || !result.streams || result.streams.length === 0) {
    throw new Error('Could not extract direct stream for this YouTube video. YouTube may require account verification, or the video is private/age-restricted.');
  }

  const title = result.title || meta.title || `YouTube Video (${videoId})`;
  const author = result.author || meta.author_name || 'YouTube Creator';
  const thumb = result.thumbnail || highResThumb;

  const downloadOptions = [];
  const backendBase = (process.env.YTDLP_BACKEND_URL || 'https://savemanager-api.onrender.com').replace(/\/+$/, '');
  const audio = result.streams.filter(s => /^audio\/(mp4|webm|mpeg|ogg|aac)\b/i.test(s.mimeType))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  const videos = result.streams.filter(s => s.mimeType?.startsWith('video/mp4'))
    .sort((a, b) => (b.height || 0) - (a.height || 0));
  let preview = null;
  const sizes = new Set();
  for (const video of videos) {
    const quality = video.qualityLabel || (video.height ? `${video.height}p` : 'Original');
    const combined = Boolean(video.audioChannels || video.audioQuality || /mp4a|opus/i.test(video.mimeType));
    if (combined && !preview) preview = video.url;
    if (sizes.has(quality) || (!combined && !audio)) continue;
    sizes.add(quality);
    const params = new URLSearchParams({
      video_url: video.url, require_audio: '1', filename: 'youtube_' + videoId + '_' + quality + '.mp4'
    });
    if (!combined) params.set('audio_url', audio.url);
    downloadOptions.push({
      type: 'video', hasAudio: true, label: quality + ' Video with sound',
      quality, format: 'mp4', url: backendBase + '/mux?' + params
    });
  }
  if (audio) {
    const subtype = audio.mimeType.split(';')[0].split('/')[1].toLowerCase();
    downloadOptions.push({
      type: 'audio', label: 'Audio Only',
      quality: audio.bitrate ? Math.round(audio.bitrate / 1000) + ' kbps' : null,
      format: ({ mp4: 'm4a', mpeg: 'mp3' })[subtype] || subtype,
      url: audio.url,
      sizeEstimate: audio.contentLength ? (audio.contentLength / 1048576).toFixed(1) + ' MB' : null
    });
  } else if (preview) {
    const params = new URLSearchParams({url: preview, filename: 'youtube_' + videoId + '_audio.mp3'});
    downloadOptions.push({type: 'audio', label: 'Audio Only', format: 'mp3', url: backendBase + '/audio?' + params});
  }
  if (!downloadOptions.length) throw new Error('No downloadable YouTube streams found.');

  // Thumbnail
  downloadOptions.push({
    type: 'image', label: 'Thumbnail',
    quality: 'Original',
    format: 'jpg',
    url: thumb
  });

  return {
    platform: 'youtube',
    id: videoId,
    title: title,
    author: author,
    thumbnail: thumb,
    videoUrl: preview,
    downloadOptions: downloadOptions
  };
}

export default async function handler(req, res) {
  const url = req.query?.url || req.body?.url;
  if (!url) {
    return res.status(400).json({ error: 'URL parameter is required' });
  }

  try {
    const data = await getYouTubeMedia(url);
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to fetch YouTube video' });
  }
}
