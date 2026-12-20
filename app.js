function symbol(name) {
  return '<svg class="symbol" aria-hidden="true"><use href="/assets/symbols.svg#' + name + '"/></svg>';
}

const AppState = {
  currentPlatform: 'auto',
  isLoading: false,
  currentMedia: null,
  history: []
};

const DOM = {
  body: document.body,
  downloadForm: document.getElementById('downloadForm'),
  urlInput: document.getElementById('urlInput'),
  clearInputBtn: document.getElementById('clearInputBtn'),
  pasteBtn: document.getElementById('pasteBtn'),
  submitBtn: document.getElementById('submitBtn'),
  detectedBadge: document.getElementById('detectedPlatformBadge'),
  detectedIcon: document.getElementById('detectedPlatformIcon'),
  detectedName: document.getElementById('detectedPlatformName'),
  segmentItems: document.querySelectorAll('.segment-item'),
  errorBanner: document.getElementById('errorBanner'),
  errorTitle: document.getElementById('errorTitle'),
  errorMessage: document.getElementById('errorMessage'),
  errorCloseBtn: document.getElementById('errorCloseBtn'),
  loadingCard: document.getElementById('loadingCard'),
  loadingSubtitle: document.getElementById('loadingSubtitle'),
  resultSection: document.getElementById('resultSection'),
  resultCard: document.getElementById('resultSection'),
  resPlatformName: document.getElementById('resPlatformName'),
  resMediaAuthor: document.getElementById('resMediaAuthor'),
  resMediaTitle: document.getElementById('resMediaTitle'),
  formatSwitch: document.getElementById('formatSwitch'),
  downloadStatus: document.getElementById('downloadStatus'),
  previewVideo: document.getElementById('previewVideoPlayer'),
  previewAudio: document.getElementById('previewAudioPlayer'),
  previewSound: document.getElementById('previewSound'),
  previewImage: document.getElementById('previewImage'),
  mediaDurationBadge: document.getElementById('mediaDurationBadge'),
  downloadOptionsGrid: document.getElementById('downloadOptionsGrid'),
  copyShareLinkBtn: document.getElementById('copyShareLinkBtn'),
  resetBtn: document.getElementById('resetBtn'),
  historyToggleBtn: document.getElementById('historyToggleBtn'),
  historyDrawer: document.getElementById('historyDrawer'),
  drawerBackdrop: document.getElementById('drawerBackdrop'),
  historyCloseBtn: document.getElementById('historyCloseBtn'),
  historyList: document.getElementById('historyList'),
  historyCount: document.getElementById('historyCount'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  toastContainer: document.getElementById('toastContainer'),
  pwaInstallHeaderBtn: document.getElementById('pwaInstallHeaderBtn'),
  pwaInstallBanner: document.getElementById('pwaInstallBanner'),
  pwaBannerInstallBtn: document.getElementById('pwaBannerInstallBtn'),
  pwaBannerDismissBtn: document.getElementById('pwaBannerDismissBtn'),
  iosInstallModal: document.getElementById('iosInstallModal'),
  iosModalCloseBtn: document.getElementById('iosModalCloseBtn'),
  iosModalDismissBtn: document.getElementById('iosModalDismissBtn')
};

function detectPlatform(url) {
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

const SVG_ICONS = {
  link: symbol('link'),
  instagram: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="5" ry="5"></rect><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"></path><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"></line></svg>`,
  tiktok: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 0 1-5.2 1.74 2.89 2.89 0 0 1 2.31-4.64c.298-.002.595.042.88.13V9.4a6.33 6.33 0 0 0-1-.08A6.34 6.34 0 0 0 3 15.66a6.34 6.34 0 0 0 10.82 4.49 6.3 6.3 0 0 0 1.86-4.49V8.58a8.27 8.27 0 0 0 4.84 1.56V6.69h-.93z"/></svg>`,
  youtube: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>`,
  facebook: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`,
  pinterest: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.373 0 0 5.372 0 12c0 5.084 3.163 9.426 7.627 11.174-.105-.949-.2-2.405.042-3.441.218-.937 1.407-5.965 1.407-5.965s-.359-.719-.359-1.782c0-1.668.967-2.914 2.171-2.914 1.023 0 1.518.769 1.518 1.69 0 1.029-.655 2.568-.994 3.995-.283 1.194.599 2.169 1.777 2.169 2.133 0 3.772-2.249 3.772-5.495 0-2.873-2.064-4.882-5.012-4.882-3.414 0-5.418 2.561-5.418 5.207 0 1.031.397 2.138.893 2.738.098.119.112.224.083.345-.09.375-.291 1.199-.332 1.365-.053.22-.174.267-.402.161-1.499-.698-2.436-2.889-2.436-4.649 0-3.785 2.75-7.262 7.929-7.262 4.163 0 7.398 2.967 7.398 6.931 0 4.136-2.607 7.464-6.227 7.464-1.216 0-2.359-.631-2.75-1.378l-.748 2.853c-.271 1.043-1.002 2.35-1.492 3.146C9.57 23.812 10.763 24 12 24c6.627 0 12-5.373 12-12 0-6.628-5.373-12-12-12z"/></svg>`,
  twitter: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`
};

function updateUrlDetectionUI() {
  const url = DOM.urlInput.value.trim();
  DOM.clearInputBtn.style.display = url ? 'inline-flex' : 'none';

  if (!url) {
    DOM.detectedBadge.className = 'platform-indicator-tag';
    DOM.detectedIcon.innerHTML = SVG_ICONS.link;
    DOM.detectedName.textContent = 'RAW URL';
    return;
  }

  const detected = detectPlatform(url);
  if (detected && SVG_ICONS[detected]) {
    DOM.detectedBadge.className = `platform-indicator-tag detected-${detected}`;
    DOM.detectedIcon.innerHTML = SVG_ICONS[detected];
    DOM.detectedName.textContent = detected.toUpperCase();
  } else {
    DOM.detectedBadge.className = 'platform-indicator-tag';
    DOM.detectedIcon.innerHTML = SVG_ICONS.link;
    DOM.detectedName.textContent = 'RAW URL';
  }
}

// Switch Platform Tabs
window.switchPlatformTab = function(platform) {
  AppState.currentPlatform = platform;
  AppState.instagramMode = null;
  document.getElementById('inputHint').textContent = '';
  document.querySelectorAll('[data-instagram]').forEach(btn => btn.setAttribute('aria-pressed', 'false'));
  DOM.body.setAttribute('data-active-platform', platform);

  DOM.segmentItems.forEach(item => {
    const p = item.getAttribute('data-platform');
    item.classList.toggle('is-active', p === platform);
    item.setAttribute('aria-pressed', String(p === platform));
  });

  const placeholders = {
    auto: 'Paste a link here',
    instagram: 'Instagram link',
    tiktok: 'TikTok link',
    youtube: 'YouTube link',
    facebook: 'Facebook link',
    pinterest: 'Pinterest link',
    twitter: 'X / Twitter link'
  };

  DOM.urlInput.placeholder = placeholders[platform] || placeholders.auto;
};

function instagramMode(mode) {
  switchPlatformTab('instagram');
  AppState.instagramMode = mode;
  stopPreview();
  DOM.resultSection.style.display = 'none';
  hideError();
  const story = mode === 'story';
  DOM.urlInput.placeholder = story ? 'Story link' : 'Post link';
  document.getElementById('inputHint').textContent = story
    ? 'Copy the link to one active Story. Instagram may require sign-in.'
    : 'Copy a public photo, video or carousel link. You can save each available item.';
  document.querySelector('[data-instagram="' + mode + '"]').setAttribute('aria-pressed', 'true');
  DOM.urlInput.focus();
  DOM.urlInput.select();
}

document.querySelectorAll('[data-instagram]').forEach(btn => {
  btn.addEventListener('click', () => instagramMode(btn.dataset.instagram));
});

document.querySelectorAll('.topic-filters button').forEach(btn => {
  btn.addEventListener('click', () => {
    const topic = btn.textContent;
    document.querySelectorAll('.topic-filters button').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    document.querySelectorAll('[data-topic]').forEach(row => {
      row.hidden = topic !== 'All' && row.dataset.topic !== topic;
    });
  });
});

// Clipboard Paste
async function pasteFromClipboard() {
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      const text = await navigator.clipboard.readText();
      if (text) {
        DOM.urlInput.value = text.trim();
        updateUrlDetectionUI();
        showToast('Link pasted', 'success');
        DOM.urlInput.blur();
        return;
      }
    }
    DOM.urlInput.focus();
  } catch (err) {
    DOM.urlInput.focus();
    showToast("Paste the link into the field from your clipboard.");
  }
}

function showToast(message, type = 'info') {
  let container = DOM.toastContainer || document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    container.id = 'toastContainer';
    document.body.appendChild(container);
    DOM.toastContainer = container;
  }
  const toast = document.createElement('div');
  toast.className = 'toast';
  const icon = type === 'success' ? '✓' : type === 'error' ? '✕' : 'ℹ';
  toast.innerHTML = `<span style="color: var(--accent-light); font-family: var(--font-mono); margin-right: 6px;">[${icon}]</span> <span></span>`;
  toast.lastElementChild.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    setTimeout(() => {
      if (typeof toast.remove === 'function') toast.remove();
      else if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 250);
  }, 3200);
}

function showError(title, message) {
  DOM.errorTitle.textContent = title || 'Extraction Failed';
  DOM.errorMessage.textContent = message || 'Could not parse media from URL. Ensure video is public.';
  DOM.errorBanner.style.display = 'flex';
  DOM.errorBanner.scrollIntoView({ block: 'nearest' });
}

function hideError() {
  DOM.errorBanner.style.display = 'none';
}

// Status Ticker Simulation
let tickerTimer = null;
const TICKER_STEPS = [
  'Resolving media link...',
  'Fetching video information...',
  'Preparing download formats...'
];

function runTerminalTicker() {
  let stepIdx = 0;
  DOM.loadingSubtitle.textContent = TICKER_STEPS[0];
  clearInterval(tickerTimer);

  tickerTimer = setInterval(() => {
    stepIdx++;
    if (stepIdx < TICKER_STEPS.length) {
      DOM.loadingSubtitle.textContent = TICKER_STEPS[stepIdx];
    }
  }, 450);
}

// Form Submission
function youtubeId(url) {
  if (detectPlatform(url) !== 'youtube') return null;
  const u = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url);
  const id = u.hostname === 'youtu.be' ? u.pathname.split('/')[1] :
    u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1];
  return /^[\w-]{11}$/.test(id) ? id : null;
}

let recentYoutube;
async function handleDownloadSubmit(e) {
  if (e) e.preventDefault();
  if (AppState.isLoading) return;

  const url = DOM.urlInput.value.trim();
  if (!url) {
    showError('Link Required', 'Paste a link to a post, Story or video.');
    DOM.urlInput.focus();
    return;
  }

  // Release the on-screen keyboard before scrolling to a result or error.
  DOM.urlInput.blur();
  if (AppState.instagramMode === 'story' && url.includes('instagram.com') &&
      !/instagram\.com\/stories\//i.test(url)) {
    showError('Story link needed', 'Copy a link to one active Story from the share menu.');
    return;
  }
  if (AppState.instagramMode === 'post' && url.includes('instagram.com') &&
      !/instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv|share)\//i.test(url)) {
    showError('Post link needed', 'Copy a public post or Reel link, or choose Auto.');
    return;
  }
  hideError();
  stopPreview();
  DOM.submitBtn.disabled = true;
  AppState.isLoading = true;
  DOM.submitBtn.classList.add('is-loading');
  DOM.loadingCard.style.display = 'block';
  DOM.resultSection.style.display = 'none';
  DOM.loadingCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  runTerminalTicker();

  const platform = AppState.currentPlatform;
  const id = ['auto','youtube'].includes(platform) && youtubeId(url);

  try {
    const res = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, platform })
    });

    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      throw new Error(json?.error || 'Could not find media. Check the link and try again.');
    }

    const media = { ...json.data, originalUrl: url };
    if (id) recentYoutube = {id, time:Date.now(), media};
    renderMediaResult(media);
    saveToHistory(media);
  } catch (err) {
    if (id) {
      if (recentYoutube?.id === id && Date.now() - recentYoutube.time < 300000) {
        renderMediaResult(recentYoutube.media);
        DOM.downloadStatus.textContent = 'Showing the last available formats for this video.';
      } else {
        renderMediaResult({id, originalUrl:url, platform:'youtube', title:'YouTube preview',
          previewOnly:true, downloadOptions:[]});
      }
      return;
    }
    showError('Could not load media', err.message);
  } finally {
    clearInterval(tickerTimer);
    DOM.loadingCard.style.display = 'none';
    DOM.submitBtn.classList.remove('is-loading');
    DOM.submitBtn.disabled = false;
    AppState.isLoading = false;
  }
}

// Older history entries used display labels for format detection.
function downloadType(option) {
  if (option.type) return option.type;
  if (/^(audio only|original audio|audio track|mp3 audio)/i.test(option.label)
      || /^(m4a|mp3|aac|ogg|opus|wav|flac|weba)$/i.test(option.format)) return 'audio';
  return /^(jpe?g|png|webp|gif)$/i.test(option.format) ? 'image' : 'video';
}

const formats = {
  video: ['Video', 'play_rectangle_fill'],
  audio: ['Audio Only', 'music_note_2'],
  image: ['Image', 'photo_fill']
};

let previewEvents;
const embed = document.getElementById('embeddedPreview');
const switchPlayer = document.getElementById('switchPlayer');
const phone = matchMedia('(pointer: coarse) and (max-width: 900px)');

function stopPreview() {
  embed.replaceChildren();
  switchPlayer.hidden = true;
  switchPlayer.onclick = null;
  previewEvents?.abort();
  for (const player of [DOM.previewVideo, DOM.previewAudio]) {
    player.onloadedmetadata = player.onerror = null;
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
  DOM.previewSound.hidden = true;
}

// Play the two adaptive tracks without downloading and merging an entire movie
// just to preview it. Both media elements can follow CDN redirects natively.
function setPreview(media, audioOnly, useEmbed = phone.matches || media.previewOnly) {
  stopPreview();
  previewEvents = new AbortController();
  const options = { signal: previewEvents.signal };
  const { previewVideo: video, previewAudio: audio, previewImage: image } = DOM;
  const split = !audioOnly && media.previewAudioUrl;
  const showVideo = !audioOnly && media.videoUrl;
  const showImage = !showVideo && media.thumbnail;
  video.parentElement.hidden = !(showVideo || showImage || audioOnly);
  video.style.display = showVideo ? 'block' : 'none';
  video.poster = media.thumbnail || '';
  image.style.display = showImage ? 'block' : 'none';
  if (showImage) image.src = media.thumbnail;
  DOM.mediaDurationBadge.hidden = !media.duration || !!audioOnly;
  audio.hidden = !audioOnly;
  audio.controls = !!audioOnly;
  audio.muted = false;
  audio.volume = 1;
  const id = media.platform === 'youtube' && !audioOnly && youtubeId(media.originalUrl);
  if (id) {
    switchPlayer.hidden = !showVideo;
    switchPlayer.textContent = useEmbed ? 'Use direct player' : 'Use YouTube player';
    switchPlayer.onclick = () => setPreview(media, null, !useEmbed);
    if (useEmbed) {
      video.parentElement.hidden = false;
      video.style.display = image.style.display = 'none';
      DOM.mediaDurationBadge.hidden = true;
      const frame = document.createElement('iframe');
      frame.title = 'YouTube video player';
      frame.src = 'https://www.youtube-nocookie.com/embed/' + id + '?playsinline=1';
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.allow = 'encrypted-media; picture-in-picture; fullscreen';
      frame.allowFullscreen = true;
      embed.append(frame);
      return;
    }
  }
  if (audioOnly) {
    const sources = [audioOnly.url];
    if (audioOnly.proxyUrl && audioOnly.proxyUrl !== audioOnly.url) sources.push(audioOnly.proxyUrl);
    const alternate = alternateProcessor(audioOnly);
    if (alternate) sources.push(alternate);
    audio.src = sources.shift();
    audio.addEventListener('error', () => {
      if (sources.length) {
        audio.src = sources.shift();
        return;
      }
      DOM.downloadStatus.textContent = 'Audio preview unavailable. Try Save or extract a fresh link.';
    }, options);
    return;
  }
  if (!showVideo) return;
  video.src = media.videoUrl;
  if (media.platform !== 'youtube') {
    // Some hosts return several qualities, one of which can already be stale.
    const alternatives = (media.downloadOptions || []).filter(o =>
      downloadType(o) === 'video' && o.url !== media.videoUrl && !o.url.includes('/mux?'));
    video.addEventListener('error', () => {
      const next = alternatives.shift();
      if (next) video.src = next.url;
      else DOM.downloadStatus.textContent = 'Preview unavailable. Try another format or refresh the link.';
    }, options);
    return;
  }
  function fallback() {
    if (id && !options.signal.aborted) return setPreview(media, null, true);
    if (options.signal.aborted || !media.previewMuxUrl) return;
    previewEvents.abort();
    audio.pause();
    DOM.previewSound.hidden = true;
    DOM.downloadStatus.textContent = 'Loading a short preview with sound…';
    const processor = media.downloadOptions.find(o => o.proxyUrl + '&preview=1' === media.previewMuxUrl);
    let alternate = alternateProcessor(processor);
    video.src = media.previewMuxUrl;
    video.onloadedmetadata = () => {
      DOM.downloadStatus.textContent = 'Short preview. Save downloads the full video.';
    };
    video.onerror = () => {
      if (alternate) {
        video.src = alternate + '&preview=1';
        alternate = null;
        video.play().catch(() => {});
        return;
      }
      DOM.downloadStatus.textContent = 'Preview unavailable. Try another format or extract a fresh link.';
    };
    video.play().catch(() => {});
  }
  video.addEventListener('error', fallback, options);
  if (!split) return;
  audio.src = split;
  audio.preload = 'metadata';
  DOM.previewSound.hidden = false;
  const mute = document.getElementById('previewMute');
  const volume = document.getElementById('previewVolume');
  volume.value = 1;
  mute.textContent = 'Mute';
  mute.addEventListener('click', () => {
    audio.muted = !audio.muted;
    mute.textContent = audio.muted ? 'Unmute' : 'Mute';
  }, options);
  volume.addEventListener('input', () => {
    audio.volume = Number(volume.value);
    audio.muted = false;
    mute.textContent = 'Mute';
  }, options);
  function sync() {
    if (audio.readyState && Math.abs(video.currentTime - audio.currentTime) > 0.25) {
      audio.currentTime = video.currentTime;
    }
  }
  function playTogether() {
    if (video.paused || video.seeking) return;
    sync();
    if (audio.paused) audio.play().catch(err => {
      if (err.name !== 'AbortError') fallback();
    });
  }
  video.addEventListener('play', playTogether, options);
  video.addEventListener('playing', playTogether, options);
  video.addEventListener('seeked', playTogether, options);
  video.addEventListener('timeupdate', () => {
    if (!video.paused && !video.seeking && !audio.paused) sync();
  }, options);
  video.addEventListener('ratechange', () => { audio.playbackRate = video.playbackRate; }, options);
  for (const event of ['pause', 'waiting', 'seeking', 'ended']) {
    video.addEventListener(event, () => audio.pause(), options);
  }
  audio.addEventListener('error', fallback, options);
}

const desktopSave = document.getElementById('desktopSave');
const useDesktop = document.getElementById('useDesktop');
desktopSave.open = location.hash === '#desktop';

function desktopRequest(link, type, format) {
  const params = new URL(link.href).searchParams;
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type, format, source: params.get(type === 'audio' ? 'url' : 'video_url'),
      audio: params.get('audio_url')
    })
  };
}

function alternateProcessor(opt) {
  if (!opt?.fallbackBackend || !opt.proxyUrl) return null;
  const url = new URL(opt.proxyUrl, location.href);
  if (!['/mux', '/audio'].includes(url.pathname)) return null;
  return opt.fallbackBackend + url.pathname + url.search;
}

const deviceSave = document.getElementById('deviceSave');
function saveBlob(file, filename) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(file);
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
}

function deviceOptions(link, video) {
  const params = new URL(link.href).searchParams;
  const picture = video && params.get('video_url');
  const sound = params.get(video ? 'audio_url' : 'url');
  const tracks = [picture, sound].filter(Boolean);
  if (!tracks.length || !tracks.every(u => /^https:\/\/[\w.-]+\.googlevideo\.com\/videoplayback\?/.test(u))) return;
  if (!video && !new URL(sound).searchParams.get('mime')?.startsWith('audio/')) return;
  deviceSave.hidden = false;
  deviceSave.replaceChildren();
  const direct = (text, url) => {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = text;
    deviceSave.append(a);
  };
  if (!picture || !sound) {
    direct(video ? 'Open video' : 'Open audio', tracks[0]);
    deviceSave.append(' and select Download in the player’s ⋮ menu.');
    return;
  }
  deviceSave.append('To combine on this device, save the ');
  direct('video track', picture);
  deviceSave.append(' and ');
  direct('audio track', sound);
  deviceSave.append(' using Download in each player’s ⋮ menu. Then choose both files below. They stay on this device.');
  const label = document.createElement('label');
  label.textContent = 'Choose both files and save MP4';
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.className = 'visually-hidden';
  label.append(input);
  const info = document.createElement('span');
  info.role = 'status';
  deviceSave.append(label, info);
  input.onchange = async () => {
    const files = Array.from(input.files);
    input.value = '';
    const expected = tracks.map(u => Number(new URL(u).searchParams.get('clen'))).sort();
    if (files.length !== 2 || (expected.every(Boolean) && String(expected) !== String(files.map(f => f.size).sort()))) {
      info.textContent = 'Select the two complete files for this quality.';
      return;
    }
    input.disabled = true;
    info.textContent = 'Combining tracks…';
    try {
      const {combine} = await import('./assets/combine.js');
      const file = await combine(files, percent => { info.textContent = 'Combining ' + percent + '%'; });
      saveBlob(file, link.download);
      info.textContent = 'MP4 ready. Check your downloads.';
    } catch {
      info.textContent = 'Could not combine these files. Try another quality or the desktop helper.';
    } finally { input.disabled = false; }
  };
}

async function saveMedia(link, media, opt, type) {
  if (link.getAttribute('aria-busy') === 'true') return;
  const caption = link.querySelector('span');
  const status = message => {
    if (AppState.currentMedia === media && link.isConnected) DOM.downloadStatus.textContent = message;
  };
  link.setAttribute('aria-busy', 'true');
  caption.textContent = 'Saving…';
  const video = type === 'video';
  const desktop = media.platform === 'youtube' && !desktopSave.hidden && useDesktop.checked;
  deviceSave.hidden = true;
  const active = () => AppState.currentMedia === media && link.isConnected;
  const id = !desktop && media.platform === 'youtube' && youtubeId(media.originalUrl);
  status(video ? 'Preparing video with sound. Keep this page open.' : 'Preparing audio. Keep this page open.');
  try {
    if (id) {
      try {
        const { prepareFile, verificationToken } = await import('./assets/youtube-save.js');
        let token;
        try {
          token = await verificationToken(document.getElementById('downloadVerification'), status, active);
        } catch {
          return status('Verification unavailable. Reload the page and try again.');
        }
        if (!active()) return;
        status(video ? 'Preparing MP4 with sound…' : 'Preparing MP3…');
        const file = await prepareFile(id, type, opt.quality, status, active, token);
        if (!active()) return;
        // The provider serves attachments directly. Keep the link for browsers
        // that require another tap after a long asynchronous operation.
        const ready = document.createElement('a');
        ready.href = file.href;
        ready.rel = 'noreferrer';
        ready.download = 'youtube_' + id + (video ? '.mp4' : '.mp3');
        ready.textContent = 'Download ' + (video ? 'MP4' : 'MP3') +
          (file.bytes ? ' (' + (file.bytes / 1048576).toFixed(1) + ' MB)' : '');
        status('File ready. If the download hasn’t started, tap below.');
        deviceSave.replaceChildren(ready);
        deviceSave.hidden = false;
        ready.click();
        return;
      } catch (error) {
        if (!active()) return;
        if (error.name === 'SecurityError') return status('Verification failed. Tap Save to try again.');
        if (media.previewOnly) return status('The download service could not prepare this link. Try again later.');
        deviceOptions(link, video);
        status('Trying another download service…');
      }
    }
    let response;
    const sources = desktop ? ['http://127.0.0.1:18798/save'] : [link.href];
    const alternate = alternateProcessor(opt);
    if (!desktop && alternate) sources.push(alternate);
    if (!desktop && opt.alternateUrl) sources.push(opt.alternateUrl);
    let firstError;
    for (const url of sources) {
      try {
        response = await fetch(url, desktop ? desktopRequest(link, type, opt.format) : undefined);
        if (response.status === 422) {
          const details = await response.json().catch(() => null);
          return status(details?.detail || 'A required track is missing. Try another format.');
        }
        const mime = response.headers.get('content-type') || '';
        if (!response.ok || !mime.startsWith(type + '/')) {
          const error = /json/.test(mime) ? await response.json().catch(() => null) : null;
          if (error?.detail?.includes('media host rejected') && !deviceSave.hidden) {
            status('The server couldn’t retrieve this track. Use the browser option below.');
            return;
          }
          throw new Error(error?.detail || 'The source did not return a ' + type + ' file. Try another format.');
        }
        break;
      } catch (err) {
        firstError ||= err;
        if (url === sources.at(-1)) throw firstError;
        status('Trying another download service…');
      }
    }
    const file = await response.blob();
    const expected = Number(response.headers.get('content-length'));
    if (!file.size || (expected && file.size !== expected)) throw new Error('Incomplete file. Please try again.');
    saveBlob(file, link.download);
    if (link.isConnected) deviceSave.hidden = true;
    status('File ready. Check your downloads.');
  } catch (err) {
    if (err.name === 'AbortError') return status('Save canceled.');
    if (desktop && err instanceof TypeError) {
      return status('Could not reach desktop FFmpeg. Start the helper and allow local network access, then try Save again.');
    }
    if (!desktop && media.platform === 'youtube' && !deviceSave.hidden) {
      status('Online save unavailable. Use the browser option below.');
    } else if (!desktop && media.platform === 'youtube' && link.isConnected && AppState.currentMedia === media && !desktopSave.hidden) {
      desktopSave.open = true;
      status('Online saving failed. Start desktop FFmpeg, check the box above and try Save again.');
    } else {
      status(err instanceof TypeError ? 'Download interrupted. Extract the link again.' : err.message);
    }
    if (!video && deviceSave.hidden && opt.alternateUrl && link.isConnected && AppState.currentMedia === media) {
      const direct = document.createElement('a');
      direct.href = opt.url;
      direct.target = '_blank';
      direct.rel = 'noopener noreferrer';
      direct.textContent = 'Open the audio and use your browser’s download menu.';
      DOM.downloadStatus.append(' ', direct);
    }
  } finally {
    link.removeAttribute('aria-busy');
    caption.textContent = 'Save';
  }
}

function renderDownloadOptions(media) {
  deviceSave.hidden = true;
  desktopSave.hidden = media.platform !== 'youtube' || media.previewOnly || (phone.matches && location.hash !== '#desktop');
  const grid = DOM.downloadOptionsGrid;
  const controls = DOM.formatSwitch;
  controls.replaceChildren();
  grid.replaceChildren();
  DOM.downloadStatus.textContent = '';
  const options = (media.downloadOptions || []).filter(o => /^https?:\/\//i.test(o.url));
  const groups = { video: [], audio: [], image: [] };
  for (const option of options) {
    // Do not offer old, unverified YouTube video links from local history.
    if (media.platform === 'youtube' && downloadType(option) === 'video' &&
        (!option.hasAudio || !option.proxyUrl?.includes('require_audio=1'))) continue;
    groups[downloadType(option)]?.push(option);
  }
  groups.audio = groups.audio.filter(a => !groups.video.some(v => v.url === a.url)
    && a.label !== 'Audio Track (Original Sound)' && a.label !== 'Audio Only (MP3/AAC)');
  const online = () => media.platform === 'youtube' && (desktopSave.hidden || !useDesktop.checked) && youtubeId(media.originalUrl);
  useDesktop.onchange = () => select(controls.querySelector('[aria-pressed=true]')?.dataset.type || 'video');

  function select(type) {
    deviceSave.hidden = true;
    DOM.downloadStatus.textContent = '';
    if (media.platform === 'youtube') setPreview(media, type === 'audio' ? groups.audio[0] : null);
    for (const button of controls.children) {
      button.setAttribute('aria-pressed', String(button.dataset.type === type));
    }
    grid.replaceChildren();
    const mp3 = type === 'audio' && online();
    for (const opt of mp3 ? groups[type].slice(0, 1) : groups[type]) {
      const row = document.createElement('div');
      row.className = 'deck-item-row';
      row.innerHTML = '<div class="deck-meta-info"><span class="deck-format-name"></span><span class="deck-format-sub"></span></div>' +
        '<a class="tactile-download-link">' + symbol('arrow_down_to_line') + '<span>Save</span></a>';

      const name = type === 'audio' ? 'Audio Only' : opt.label || formats[type][0];
      const details = mp3 ? 'MP3 · Original format as backup' : [opt.format?.toUpperCase(), opt.quality, opt.sizeEstimate]
        .filter(value => value && !name.toLowerCase().includes(String(value).toLowerCase())).join(' · ');
      row.querySelector('.deck-format-name').textContent = name;
      row.querySelector('.deck-format-sub').textContent = details;
      const link = row.querySelector('a');
      const filename = opt.filename || [media.platform, media.id, type].join('_') + '.' + opt.format;
      const proxy = opt.proxyUrl || (/\/(mux|audio)\?/.test(opt.url) ? opt.url
        : '/api/proxy?' + new URLSearchParams({url: opt.url, filename}));
      if (!/^(https?:\/\/|\/api\/proxy\?)/i.test(proxy)) continue;
      link.href = proxy;
      link.download = filename;
      link.setAttribute('aria-label', 'Save ' + name + ' ' + details);
      if (type === 'audio' || (type === 'video' && (media.platform === 'youtube' || link.pathname === '/mux'))) {
        link.addEventListener('click', event => {
          event.preventDefault();
          saveMedia(link, media, opt, type);
        });
      }
      grid.appendChild(row);
    }
  }

  for (const [type, [label, icon]] of Object.entries(formats)) {
    if (!groups[type]?.length) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.type = type;
    button.setAttribute('aria-controls', grid.id);
    button.innerHTML = symbol(icon);
    button.append(label);
    button.addEventListener('click', () => select(type));
    controls.appendChild(button);
  }
  if (controls.firstElementChild) select(controls.firstElementChild.dataset.type);
  else if (media.previewOnly) {
    setPreview(media, null, true);
    // The hosted job API needs only a public video ID, even when format lookup fails.
    for (const type of ['video','audio']) {
      const row = document.createElement('div');
      row.className = 'deck-item-row';
      const label = type === 'video' ? 'MP4 with sound · Best available' : 'Audio Only · MP3';
      row.textContent = label;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tactile-download-link';
      button.setAttribute('aria-label', 'Save ' + label);
      button.innerHTML = symbol('arrow_down_to_line') + '<span>Save</span>';
      button.onclick = () => saveMedia(button, media, {}, type);
      row.append(button);
      grid.append(row);
    }
  }
  else {
    stopPreview();
    DOM.downloadStatus.textContent = 'No current formats. Extract this link again.';
  }
}

function renderMediaResult(result, index = 0, navigating = false) {
  if (result.timestamp && result.platform === 'youtube' && result.originalUrl && !result.previewMuxUrl &&
      result.downloadOptions?.some(o => downloadType(o) === 'video')) {
    switchPlatformTab('youtube');
    DOM.urlInput.value = result.originalUrl;
    updateUrlDetectionUI();
    handleDownloadSubmit();
    return;
  }
  const items = result.items || [];
  const media = items.length ? { ...items[index], originalUrl: result.originalUrl } : result;
  const picker = document.getElementById('itemPicker');
  picker.hidden = items.length < 2;
  if (!picker.hidden) {
    document.getElementById('itemPosition').textContent = 'Item ' + (index + 1) + ' of ' + items.length;
    const previous = document.getElementById('prevItem');
    const next = document.getElementById('nextItem');
    previous.disabled = index === 0;
    next.disabled = index === items.length - 1;
    previous.onclick = () => renderMediaResult(result, index - 1, true);
    next.onclick = () => renderMediaResult(result, index + 1, true);
  }
  AppState.currentMedia = media;
  DOM.resultSection.querySelector('.status-pill-ready').textContent = media.previewOnly ? 'PREVIEW' : 'READY';
  DOM.resPlatformName.textContent = (media.platform || 'Media').toUpperCase();
  DOM.resMediaAuthor.textContent = media.author || '';
  DOM.resMediaTitle.textContent = media.title || 'Media';
  if (media.platform !== 'youtube') setPreview(media);
  if (media.duration) {
    const seconds = Math.floor(media.duration);
    DOM.mediaDurationBadge.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  }
  renderDownloadOptions(media);
  DOM.copyShareLinkBtn.style.display = media.originalUrl ? 'inline-flex' : 'none';
  if (media.originalUrl) {
    DOM.urlInput.value = media.originalUrl;
    updateUrlDetectionUI();
  }
  hideError();
  DOM.loadingCard.style.display = 'none';
  DOM.resultSection.style.display = 'block';
  if (navigating) return;
  DOM.resMediaTitle.focus({ preventScroll: true });
  DOM.resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

DOM.copyShareLinkBtn?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(AppState.currentMedia.originalUrl);
    showToast('Original link copied', 'success');
  } catch {
    showToast('Could not copy link', 'error');
  }
});

// Reset
if (DOM.resetBtn) {
  DOM.resetBtn.addEventListener('click', () => {
    stopPreview();
    AppState.currentMedia = null;
    DOM.resultSection.style.display = 'none';
    if (DOM.urlInput) {
      DOM.urlInput.value = '';
      updateUrlDetectionUI();
      DOM.urlInput.focus();
    }
    if (DOM.downloadForm) {
      window.scrollTo({ top: DOM.downloadForm.offsetTop - 120, behavior: 'smooth' });
    }
  });
}

// History in LocalStorage
// Keep existing preferences and results when upgrading on the same origin.
for (const key of ['theme', 'history']) {
  try {
    const oldKey = 'savemanager_' + key;
    const value = localStorage.getItem(oldKey);
    if (value !== null) {
      if (localStorage.getItem('clipharbor_' + key) === null) localStorage.setItem('clipharbor_' + key, value);
      localStorage.removeItem(oldKey);
    }
  } catch { /* Storage may be disabled. */ }
}

function loadHistory() {
  try {
    const raw = localStorage.getItem('clipharbor_history');
    AppState.history = raw ? JSON.parse(raw) : [];
    updateHistoryUI();
  } catch (e) {
    AppState.history = [];
  }
}

function saveToHistory(media) {
  if (!media) return;
  const item = {
    id: media.id || Date.now().toString(),
    platform: media.platform,
    title: media.title,
    author: media.author,
    thumbnail: media.thumbnail,
    originalUrl: media.originalUrl,
    duration: media.duration,
    videoUrl: media.videoUrl,
    previewAudioUrl: media.previewAudioUrl,
    previewMuxUrl: media.previewMuxUrl,
    items: media.items,
    downloadOptions: media.downloadOptions,
    timestamp: Date.now()
  };

  AppState.history = [item, ...AppState.history.filter(h => h.id !== item.id)].slice(0, 20);
  try {
    localStorage.setItem('clipharbor_history', JSON.stringify(AppState.history));
  } catch (e) {}
  updateHistoryUI();
}

function updateHistoryUI() {
  const historyCount = DOM.historyCount || document.getElementById('historyCount');
  const historyList = DOM.historyList || document.getElementById('historyList');

  if (historyCount) historyCount.textContent = AppState.history.length;
  if (!historyList) return;

  if (AppState.history.length === 0) {
    historyList.innerHTML = `
      <div style="text-align: center; padding: 40px 10px; color: var(--text-dim); font-size: 0.85rem;">
        No recent downloads.
      </div>
    `;
    return;
  }

  historyList.innerHTML = '';
  AppState.history.forEach(item => {
    const el = document.createElement('div');
    el.className = 'history-item-card';
    el.style.cursor = 'pointer';
    el.innerHTML = `
      <img alt="" class="history-thumb">
      <div class="history-info">
        <div class="history-item-title"></div>
        <div class="history-item-sub"></div>
      </div>
      <button type="button" class="tactile-btn" style="padding: 4px 8px; font-size: 0.86rem;">Load</button>
    `;
    el.querySelector('img').src = item.thumbnail || '/assets/icon-192.png';
    el.querySelector('.history-item-title').textContent = item.title;
    el.querySelector('.history-item-sub').textContent = (item.platform || 'MEDIA').toUpperCase() + ' • ' + (item.author || 'Creator');

    const handleLoad = (e) => {
      if (e) e.stopPropagation();
      const resultSec = DOM.resultSection || DOM.resultCard || document.getElementById('resultSection');
      if (resultSec) {
        renderMediaResult(item);
        toggleHistoryDrawer(false);
        showToast(`Loaded "${(item.title || 'media').slice(0, 28)}..."`, 'info');
      } else {
        sessionStorage.setItem('clipharbor_pending_media', JSON.stringify(item));
        window.location.href = '/';
      }
    };

    el.addEventListener('click', handleLoad);
    const btn = el.querySelector('button');
    if (btn) btn.addEventListener('click', handleLoad);

    historyList.appendChild(el);
  });
}

function toggleHistoryDrawer(open) {
  const drawer = DOM.historyDrawer || document.getElementById('historyDrawer');
  const backdrop = DOM.drawerBackdrop || document.getElementById('drawerBackdrop');
  if (!drawer || !backdrop) return;
  const isOpen = open !== undefined ? open : !drawer.classList.contains('is-open');
  drawer.classList.toggle('is-open', isOpen);
  drawer.setAttribute('aria-hidden', String(!isOpen));
  backdrop.classList.toggle('is-open', isOpen);
  document.body.style.overflow = isOpen ? 'hidden' : '';
}

function setupHistoryListeners() {
  const toggleBtn = DOM.historyToggleBtn || document.getElementById('historyToggleBtn');
  const closeBtn = DOM.historyCloseBtn || document.getElementById('historyCloseBtn');
  const backdrop = DOM.drawerBackdrop || document.getElementById('drawerBackdrop');
  const clearBtn = DOM.clearHistoryBtn || document.getElementById('clearHistoryBtn');

  if (toggleBtn && !toggleBtn.dataset.vaultBound) {
    toggleBtn.dataset.vaultBound = 'true';
    toggleBtn.addEventListener('click', () => toggleHistoryDrawer(true));
  }
  if (closeBtn && !closeBtn.dataset.vaultBound) {
    closeBtn.dataset.vaultBound = 'true';
    closeBtn.addEventListener('click', () => toggleHistoryDrawer(false));
  }
  if (backdrop && !backdrop.dataset.vaultBound) {
    backdrop.dataset.vaultBound = 'true';
    backdrop.addEventListener('click', () => toggleHistoryDrawer(false));
  }
  if (clearBtn && !clearBtn.dataset.vaultBound) {
    clearBtn.dataset.vaultBound = 'true';
    clearBtn.addEventListener('click', () => {
      AppState.history = [];
      try {
        localStorage.removeItem('clipharbor_history');
      } catch (e) {}
      updateHistoryUI();
      showToast('History cleared', 'info');
    });
  }
}

// Only animate changes requested by the user. The head script sets the initial palette.
function initTheme() {
  const root = document.documentElement;
  const button = document.getElementById('themeToggleBtn');
  if (!button) return;
  function setTheme(theme) {
    root.dataset.theme = theme;
    const next = theme === 'dark' ? 'light' : 'dark';
    button.title = 'Switch to ' + next + ' mode';
    button.setAttribute('aria-label', button.title);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#181818' : '#fafaf9');
  }
  setTheme(root.dataset.theme === 'light' ? 'light' : 'dark');
  let timer;
  button.addEventListener('click', () => {
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.classList.add('switching');
    setTheme(theme);
    clearTimeout(timer);
    timer = setTimeout(() => root.classList.remove('switching'), 300);
    try { localStorage.setItem('clipharbor_theme', theme); } catch {}
  });
}

// Compose locally. Only the visitor's mail app can send the message.
document.getElementById('contactForm')?.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const subject = encodeURIComponent('ClipHarbor — ' + data.get('subject'));
  const body = encodeURIComponent(data.get('body'));
  window.location.href = form.action + '?subject=' + subject + '&body=' + body;
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (DOM.historyDrawer?.classList.contains('is-open')) toggleHistoryDrawer(false);
  }
});

// Event Listeners
document.addEventListener('DOMContentLoaded', () => {
  if (DOM.urlInput) {
    DOM.urlInput.addEventListener('input', updateUrlDetectionUI);
  }
  if (DOM.clearInputBtn) {
    DOM.clearInputBtn.addEventListener('click', () => {
      if (DOM.urlInput) {
        DOM.urlInput.value = '';
        updateUrlDetectionUI();
        DOM.urlInput.focus();
      }
    });
  }
  if (DOM.pasteBtn) {
    DOM.pasteBtn.addEventListener('click', pasteFromClipboard);
  }

  if (DOM.downloadForm) {
    DOM.downloadForm.addEventListener('submit', handleDownloadSubmit);
  }
  if (DOM.errorCloseBtn) {
    DOM.errorCloseBtn.addEventListener('click', hideError);
  }

  if (DOM.segmentItems && DOM.segmentItems.length > 0) {
    DOM.segmentItems.forEach(item => {
      item.addEventListener('click', () => {
        const p = item.getAttribute('data-platform');
        switchPlatformTab(p);
      });
    });
  }

  const sampleTokens = document.querySelectorAll('.sample-token');
  if (sampleTokens && sampleTokens.length > 0) {
    sampleTokens.forEach(token => {
      token.addEventListener('click', () => {
        if (DOM.urlInput) {
          switchPlatformTab('auto');
          DOM.urlInput.value = token.getAttribute('data-sample');
          updateUrlDetectionUI();
          handleDownloadSubmit();
        }
      });
    });
  }

  if (DOM.urlInput) {
    const mode = new URLSearchParams(location.search).get('mode');
    if (mode === 'post' || mode === 'story') instagramMode(mode);
    else if (mode === 'youtube') switchPlatformTab('youtube');
    else if (location.hash.startsWith('#tab-') && document.getElementById(location.hash.slice(1))) {
      switchPlatformTab(location.hash.slice(5));
    }
  }

  const pending = sessionStorage.getItem('clipharbor_pending_media');
  const resultSec = DOM.resultSection || DOM.resultCard || document.getElementById('resultSection');
  if (pending && resultSec) {
    sessionStorage.removeItem('clipharbor_pending_media');
    try {
      const media = JSON.parse(pending);
      renderMediaResult(media);
      showToast(`Loaded "${(media.title || 'media').slice(0, 25)}" from history`, 'info');
    } catch (e) {}
  }

  setupHistoryListeners();
  if (typeof loadHistory === 'function') {
    loadHistory();
  }
  initTheme();
  setupPWAController();
});

// PWA Installation & Service Worker Controller
let deferredPwaPrompt = null;

function setupPWAController() {
  // 1. Register Service Worker on window load
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then((reg) => {
          console.log('[PWA] Service Worker registered with scope:', reg.scope);
        })
        .catch((err) => {
          console.warn('[PWA] Service Worker registration failed:', err);
        });
    });
  }

  // 2. Check if already running in standalone display mode (installed app)
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true ||
    document.referrer.includes('android-app://');

  if (isStandalone) {
    console.log('[PWA] App is running in standalone mode.');
    return;
  }

  // Detect iOS Safari
  const ua = window.navigator.userAgent.toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua) && !window.MSStream;
  const isSafari = /safari/.test(ua) && !/chrome|crios|fxios|android/.test(ua);
  const isIOSSafari = isIOS && isSafari;

  const headerInstallBtn = DOM.pwaInstallHeaderBtn || document.getElementById('pwaInstallHeaderBtn');
  const banner = DOM.pwaInstallBanner || document.getElementById('pwaInstallBanner');
  const bannerInstallBtn = DOM.pwaBannerInstallBtn || document.getElementById('pwaBannerInstallBtn');
  const bannerDismissBtn = DOM.pwaBannerDismissBtn || document.getElementById('pwaBannerDismissBtn');
  const iosModal = DOM.iosInstallModal || document.getElementById('iosInstallModal');
  const iosCloseBtn = DOM.iosModalCloseBtn || document.getElementById('iosModalCloseBtn');
  const iosDismissBtn = DOM.iosModalDismissBtn || document.getElementById('iosModalDismissBtn');

  function openIOSModal() {
    if (iosModal) {
      iosModal.style.display = 'flex';
      document.body.style.overflow = 'hidden';
    }
  }

  function closeIOSModal() {
    if (iosModal) {
      iosModal.style.display = 'none';
      document.body.style.overflow = '';
    }
  }

  if (iosCloseBtn) iosCloseBtn.addEventListener('click', closeIOSModal);
  if (iosDismissBtn) iosDismissBtn.addEventListener('click', closeIOSModal);
  if (iosModal) {
    iosModal.addEventListener('click', (e) => {
      if (e.target === iosModal) closeIOSModal();
    });
  }

  // 3. Android / Chromium BeforeInstallPrompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPwaPrompt = e;

    if (headerInstallBtn) {
      headerInstallBtn.style.display = 'inline-flex';
    }

    const dismissed = sessionStorage.getItem('clipharbor_pwa_dismissed');
    if (!dismissed && banner) {
      setTimeout(() => {
        banner.style.display = 'block';
      }, 2500);
    }
  });

  // Handle Header & Banner Install Clicks
  function handleInstallClick() {
    if (deferredPwaPrompt) {
      deferredPwaPrompt.prompt();
      deferredPwaPrompt.userChoice.then((choiceResult) => {
        if (choiceResult && choiceResult.outcome === 'accepted') {
          console.log('[PWA] User accepted installation prompt');
          if (banner) banner.style.display = 'none';
          if (headerInstallBtn) headerInstallBtn.style.display = 'none';
        }
        deferredPwaPrompt = null;
      });
    } else if (isIOSSafari || isIOS) {
      openIOSModal();
    } else {
      showToast('Tap your browser menu (⋮ or Share) and choose "Add to Home Screen" to install.', 'info', 5000);
    }
  }

  if (headerInstallBtn) {
    headerInstallBtn.addEventListener('click', handleInstallClick);
  }

  if (bannerInstallBtn) {
    bannerInstallBtn.addEventListener('click', handleInstallClick);
  }

  if (bannerDismissBtn) {
    bannerDismissBtn.addEventListener('click', () => {
      if (banner) banner.style.display = 'none';
      sessionStorage.setItem('clipharbor_pwa_dismissed', '1');
    });
  }

  // On iOS Safari, show the install triggers after a short delay if not dismissed
  if ((isIOSSafari || isIOS) && !sessionStorage.getItem('clipharbor_pwa_dismissed')) {
    if (headerInstallBtn) {
      headerInstallBtn.style.display = 'inline-flex';
    }
    setTimeout(() => {
      if (banner && !sessionStorage.getItem('clipharbor_pwa_dismissed')) {
        banner.style.display = 'block';
      }
    }, 3000);
  }

  // App Installed Event
  window.addEventListener('appinstalled', () => {
    console.log('[PWA] ClipHarbor was successfully installed.');
    if (banner) banner.style.display = 'none';
    if (headerInstallBtn) headerInstallBtn.style.display = 'none';
    showToast('ClipHarbor installed.', 'success');
  });
}
