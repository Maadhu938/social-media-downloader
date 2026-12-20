"""
ClipHarbor yt-dlp Micro-Backend
Media extraction and track muxing with yt-dlp and FFmpeg.
Includes support for authenticated sessions (cookies) and DASH stream muxing.
"""

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from http.cookiejar import MozillaCookieJar
import yt_dlp
from yt_dlp.extractor.instagram import InstagramIE, InstagramStoryIE
import os
import re
import json
import time
import shutil
import tempfile
import subprocess
import logging
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request as MediaRequest, build_opener, HTTPCookieProcessor
from urllib.error import HTTPError, URLError
from http.client import HTTPException as HTTPClientError

app = FastAPI(title="ClipHarbor yt-dlp Extractor Engine", version="1.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

def format_bytes(size):
    if not size or size <= 0:
        return None
    for unit in ['B', 'KB', 'MB', 'GB']:
        if size < 1024.0:
            return f"{size:.1f} {unit}"
        size /= 1024.0
    return f"{size:.1f} TB"

def detect_platform(url: str) -> str:
    host = (urlsplit(url).hostname or "").rstrip(".")

    def matches(*domains):
        return any(host == domain or host.endswith("." + domain) for domain in domains)

    if matches("instagram.com"):
        return "instagram"
    if matches("facebook.com", "fb.watch", "fb.com"):
        return "facebook"
    if matches("pin.it") or re.search(r"(^|\.)pinterest\.(?:com|(?:com?\.)?[a-z]{2})$", host):
        return "pinterest"
    if matches("youtube.com", "youtu.be"):
        return "youtube"
    if matches("tiktok.com"):
        return "tiktok"
    if matches("twitter.com", "x.com"):
        return "twitter"
    return "video"


def get_js_runtimes() -> dict:
    """
    Build the js_runtimes dict for yt-dlp with explicit binary paths.
    yt-dlp needs a JS runtime to decrypt YouTube's signature cipher.
    Checks node and deno in common locations for both Linux (Render/Docker)
    and Windows (local dev).
    """
    candidates = {
        "node": [
            "/usr/local/bin/node",   # Docker / Render (copied from node image)
            "/usr/bin/node",
            shutil.which("node"),
        ],
        "deno": [
            "/usr/local/bin/deno",
            "/usr/bin/deno",
            shutil.which("deno"),
        ],
    }
    runtimes = {}
    for name, paths in candidates.items():
        for path in paths:
            if path and os.path.isfile(path):
                runtimes[name] = {"path": path}
                break
    return runtimes if runtimes else {"deno": {}}  # yt-dlp default fallback


def get_ffmpeg_binary() -> str:
    """Find system ffmpeg or fallback to imageio-ffmpeg static binary"""
    sys_ffmpeg = shutil.which("ffmpeg")
    if sys_ffmpeg:
        return sys_ffmpeg
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return "ffmpeg"

INSTAGRAM_DOMAINS = ["instagram.com", "www.instagram.com", "i.instagram.com", "b.instagram.com", "cdinstagram.com"]
YOUTUBE_DOMAINS = ["youtube.com", "www.youtube.com", "youtubei.googleapis.com", "googlevideo.com", "youtubekids.com"]


def _parse_netscape_lines(raw: str) -> list[tuple[str, str, str, bool]]:
    """Parse Netscape cookie lines into (name, value, domain, secure) tuples."""
    entries = []
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) >= 7:
            domain, _include, _path, secure, _expiry, name, value = parts[:7]
            entries.append((name, value, domain, secure.upper() == "TRUE"))
    return entries


def _parse_env_cookies(env_val: str, fallback_domains: list[str]) -> list[tuple[str, str, str, bool]]:
    """Parse an env cookie string into (name, value, domain, secure) tuples."""
    env_val = env_val.strip()
    if not env_val:
        return []

    entries: list[tuple[str, str, str, bool]] = []

    # Netscape format: already carries real domains
    if env_val.startswith("# Netscape") or "\tTRUE\t" in env_val or "\tFALSE\t" in env_val:
        entries.extend(_parse_netscape_lines(env_val))
        if entries:
            return entries

    # JSON format from browser extensions: preserve each cookie's domain
    if env_val.startswith("[") and env_val.endswith("]"):
        try:
            items = json.loads(env_val)
            for item in items:
                name, value = item.get("name"), item.get("value")
                if name and value:
                    domain = item.get("domain") or fallback_domains[0]
                    entries.append((name, value.strip('"\' ;'), domain.lstrip("."), True))
            if entries:
                return entries
        except Exception:
            pass

    # Key-value pairs ("sessionid=...; ds_user_id=...")
    cookies_dict = {}
    if "=" in env_val:
        for part in env_val.split(";"):
            if "=" in part:
                k, v = part.strip().split("=", 1)
                k, v = k.strip(), v.strip()
                if k and v:
                    cookies_dict[k] = v

    # Bare sessionid token
    if not cookies_dict and len(env_val) > 10 and " " not in env_val:
        cookies_dict["sessionid"] = env_val

    for name, value in cookies_dict.items():
        clean = value.strip('"\' ;')
        for domain in fallback_domains:
            entries.append((name, clean, domain, True))
    return entries


def _write_cookie_file(entries: list[tuple[str, str, str, bool]]) -> str | None:
    """Write cookie tuples to a Netscape file in the temp dir; returns path or None."""
    if not entries:
        return None
    expiry = int(time.time()) + 31536000
    lines = [
        "# Netscape HTTP Cookie File",
        "# http://curl.haxx.se/rfc/cookie_spec.html",
        "# This is a generated file!  Do not edit.",
        "",
    ]
    for name, value, domain, secure in entries:
        lines.append(f"{domain}\tTRUE\t/\t{str(secure).upper()}\t{expiry}\t{name}\t{value}")
    target_path = os.path.join(tempfile.gettempdir(), "cookies.txt")
    with open(target_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return target_path


def ensure_cookie_file() -> str | None:
    """
    Ensures a valid Netscape-formatted cookie file exists.
    Checks:
    1. Local cookies.txt
    2. INSTAGRAM_COOKIE or INSTAGRAM_SESSIONID environment variable (Instagram domains)
    3. YOUTUBE_COOKIE environment variable (YouTube/Google domains)
    Supports Netscape format, JSON format from extensions, key-value pairs, and bare tokens.
    """
    if os.path.exists("cookies.txt"):
        return "cookies.txt"

    entries: list[tuple[str, str, str, bool]] = []
    instagram = os.environ.get("INSTAGRAM_COOKIE") or os.environ.get("INSTAGRAM_SESSIONID")
    if instagram:
        entries.extend(_parse_env_cookies(instagram, INSTAGRAM_DOMAINS))
    youtube = os.environ.get("YOUTUBE_COOKIE")
    if youtube:
        entries.extend(_parse_env_cookies(youtube, YOUTUBE_DOMAINS))

    return _write_cookie_file(entries)

@app.api_route("/", methods=["GET", "HEAD", "OPTIONS", "POST"])
@app.api_route("/health", methods=["GET", "HEAD", "OPTIONS", "POST"])
def health_check():
    """UptimeRobot & Health Monitor Endpoint (Supports GET, HEAD, OPTIONS, POST)"""
    cookie_path = ensure_cookie_file()
    ffmpeg_bin = get_ffmpeg_binary()
    node_bin = shutil.which("node") or shutil.which("deno")
    js = get_js_runtimes()
    return {
        "status": "online",
        "service": "ClipHarbor yt-dlp Engine",
        "yt_dlp_version": yt_dlp.version.__version__,
        "has_cookies": bool(cookie_path),
        "has_po_token": bool(os.environ.get("PO_TOKEN")),
        "has_ffmpeg": bool(shutil.which(ffmpeg_bin) or os.path.exists(ffmpeg_bin)),
        "js_runtimes": {name: cfg.get("path") for name, cfg in js.items()},
    }

# Only media hosts from supported platforms may be passed to FFmpeg.
MEDIA_HOSTS = {
    "youtube.com": ("googlevideo.com", "youtube.com"),
    "instagram.com": ("cdninstagram.com", "instagram.com"),
    "facebook.com": ("fbcdn.net", "facebook.com"),
    "pinterest.com": ("pinimg.com",),
    "tiktok.com": ("tiktokcdn.com", "tiktokcdn-us.com", "tiktokv.com", "byteoversea.com", "muscdn.com"),
    "twitter.com": ("twimg.com",),
}


def media_origin(url):
    try:
        parsed = urlsplit(url)
        if (parsed.scheme not in ("http", "https") or parsed.username is not None
                or parsed.port not in (None, 80, 443) or "\\" in url or any(c.isspace() for c in url)):
            return None
        host = parsed.hostname or ""
        for site, domains in MEDIA_HOSTS.items():
            if any(host == domain or host.endswith("." + domain) for domain in domains):
                return "https://www." + site + "/"
    except ValueError:
        pass
    return None


def ffmpeg_input(url):
    origin = media_origin(url)
    if not origin:
        raise HTTPException(400, "Unsupported media host.")
    return ["-protocol_whitelist", "https,http,tls,tcp,crypto", "-rw_timeout", "20000000",
            "-user_agent", "Mozilla/5.0", "-referer", origin, "-i", url]


def youtube_file_size(url):
    """Only stage finite, signed Google video/audio files. Leave manifests to FFmpeg."""
    parts = urlsplit(url)
    if not (parts.hostname or "").endswith(".googlevideo.com") or not media_origin(url):
        return 0
    size = parse_qs(parts.query).get("clen", [""])[0]
    return int(size) if re.fullmatch(r"[0-9]{1,13}", size) and not is_playlist_path(parts.path) else 0


def is_playlist_path(path):
    return path.lower().endswith((".m3u8", ".mpd"))


class MediaRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not media_origin(newurl) or not urlsplit(newurl).hostname.endswith(".googlevideo.com"):
            raise HTTPException(502, "Unexpected redirect from the media host.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def stage_track(url, path, size, deadline):
    # Some CDNs close long open-ended reads without returning an error. Check the
    # byte positions and total before FFmpeg can label a partial track successful.
    opener = build_opener(MediaRedirect())
    offset = 0
    with open(path, "wb") as target:
        while offset < size:
            end = min(offset + 4 * 1024 * 1024, size) - 1
            for attempt in range(3):
                if time.monotonic() >= deadline:
                    raise HTTPException(504, "Download timed out. Try a smaller resolution.")
                req = MediaRequest(url, headers={"Range": f"bytes={offset}-{end}", "Accept-Encoding": "identity"})
                try:
                    with opener.open(req, timeout=20) as response:
                        if response.status == 206:
                            if response.headers.get("Content-Range") != f"bytes {offset}-{end}/{size}":
                                raise HTTPException(502, "The source returned an unexpected part of the file.")
                        elif response.status == 200 and offset == 0 and response.headers.get("Content-Length") == str(size):
                            end = size - 1
                        else:
                            raise HTTPException(502, "The media host did not provide the expected file.")
                        url = response.geturl()
                        while offset <= end:
                            if time.monotonic() >= deadline:
                                raise HTTPException(504, "Download timed out. Try a smaller resolution.")
                            part = response.read(min(end - offset + 1, 256 * 1024))
                            if not part:
                                raise EOFError
                            target.write(part)
                            offset += len(part)
                    break
                except HTTPError as exc:
                    logging.getLogger("uvicorn.error").warning("Media host returned HTTP %d", exc.code)
                    if exc.code in (401, 403, 410):
                        raise HTTPException(502, "The media host rejected the link. Try a fresh extraction.") from None
                    if attempt == 2:
                        raise HTTPException(502, "The source could not deliver this track.") from None
                except (HTTPClientError, URLError, TimeoutError, ConnectionError, EOFError):
                    if attempt == 2:
                        raise HTTPException(502, "The media transfer was interrupted. Try again.") from None


def stage_youtube_inputs(inputs, folder):
    paths = {}
    deadline = time.monotonic() + 360
    prepared = []
    start = 0
    for i, arg in enumerate(inputs):
        if arg != "-i":
            continue
        url = inputs[i + 1]
        size = youtube_file_size(url)
        if size:
            if url not in paths:
                if 2 * size > shutil.disk_usage(folder).free:
                    raise HTTPException(507, "Not enough temporary storage. Choose a smaller resolution.")
                dest = os.path.join(folder, f"track{len(paths)}")
                stage_track(url, dest, size, deadline)
                paths[url] = dest
            # Only allow the expected local container, never a playlist or nested URL.
            mime = parse_qs(urlsplit(url).query).get("mime", [""])[0]
            demuxer = "matroska" if "webm" in mime else "mov"
            prepared.extend(["-protocol_whitelist", "file", "-f", demuxer, "-i", paths[url]])
        else:
            prepared.extend(inputs[start:i + 2])
        start = i + 2
    return prepared


def ffmpeg_failure(exc):
    """Log the failure reason without logging signed URLs, command lines or cookies."""
    raw = (exc.stderr or b"").decode("utf-8", errors="replace")
    reason = re.sub(r"https?://\S+|[^\s]*[?&]\S+|\S{80,}", "[redacted]", raw)
    lines = [line[:200] for line in reason.splitlines()
             if not re.search(r"cookie|authorization|signature=|token=", line, re.I)]
    logging.getLogger("uvicorn.error").warning("FFmpeg exited %s: %s", exc.returncode, " | ".join(lines[-4:]))
    if "matches no streams" in raw or "empty output stream" in raw.lower():
        return HTTPException(422, "The source is missing a required track. Try another quality.")
    if re.search(r"\b(401|403|410)\b", raw):
        return HTTPException(502, "The media host rejected this stream. Extract a fresh link or try another format.")
    if re.search(r"timed? out|timeout", raw, re.I):
        return HTTPException(504, "The media host timed out. Try a smaller file.")
    return HTTPException(502, "Could not prepare this format. Try another quality or extract the link again.")


def render_file(inputs, output, filename, ext, mime, inline=False):
    name = re.sub(r"[^a-zA-Z0-9_.-]", "_", filename)[:120]
    name = os.path.splitext(name)[0] + "." + ext
    directory = tempfile.TemporaryDirectory(prefix="clipharbor_")
    path = os.path.join(directory.name, "output." + ext)
    try:
        if not inline:
            inputs = stage_youtube_inputs(inputs, directory.name)
        cmd = [get_ffmpeg_binary(), "-nostdin", "-loglevel", "error", *inputs, *output, path]
        subprocess.run(cmd, check=True, stderr=subprocess.PIPE, timeout=420 if ext == "mp4" else 180)
        if not os.path.getsize(path):
            raise HTTPException(502, "The source returned an empty file.")
        return FileResponse(path, media_type=mime, filename=name, background=BackgroundTask(directory.cleanup),
                            content_disposition_type="inline" if inline else "attachment")
    except Exception as exc:
        directory.cleanup()
        if isinstance(exc, HTTPException):
            raise
        if isinstance(exc, subprocess.TimeoutExpired):
            raise HTTPException(504, "Media processing timed out. Try a shorter clip.") from exc
        if isinstance(exc, FileNotFoundError):
            raise HTTPException(503, "Media processing is unavailable.") from exc
        if isinstance(exc, subprocess.CalledProcessError):
            raise ffmpeg_failure(exc) from None
        raise HTTPException(502, "Could not prepare this file. Extract the link again.") from exc


@app.get("/audio")
def audio_only(url: str, filename: str = "audio.mp3", format: str = "mp3"):
    # Copy standalone YouTube tracks on the same host that obtained their signed URLs.
    # Combined sources must be demuxed, with the video explicitly excluded.
    outputs = {
        "mp3": ("audio/mpeg", ["-c:a", "libmp3lame", "-q:a", "2"]),
        "m4a": ("audio/mp4", ["-c:a", "copy", "-movflags", "+faststart"]),
        "webm": ("audio/webm", ["-c:a", "copy"]),
    }
    if format not in outputs:
        raise HTTPException(400, "Unsupported audio format.")
    mime, codec = outputs[format]
    return render_file(ffmpeg_input(url), ["-map", "0:a:0", "-vn", *codec], filename, format, mime)


@app.get("/mux")
def mux_streams(video_url: str, audio_url: str | None = None, filename: str = "video.mp4",
                require_audio: bool = False, preview: bool = False):
    inputs = ffmpeg_input(video_url)
    if audio_url:
        inputs += ffmpeg_input(audio_url)
    # Require a real audio track even for a single progressive YouTube input.
    required = require_audio or media_origin(video_url) == "https://www.youtube.com/"
    audio_map = "1:a:0" if audio_url else ("0:a:0" if required else "0:a:0?")
    # A separate AAC track can be copied without re-encoding an entire long video.
    params = parse_qs(urlsplit(audio_url or "").query)
    copy_aac = (media_origin(audio_url or "") == "https://www.youtube.com/"
                and params.get("mime") == ["audio/mp4"] and params.get("itag", [""])[0] in ("139", "140", "141"))
    audio_codec = ["-c:a", "copy"] if copy_aac else ["-c:a", "aac", "-b:a", "192k"]
    output = ["-abort_on", "empty_output_stream", "-map", "0:v:0", "-map", audio_map,
              "-c:v", "copy", *audio_codec, "-avoid_negative_ts", "make_zero",
              "-shortest", "-movflags", "+faststart"]
    if preview:
        output.extend(["-t", "45"])
    return render_file(inputs, output, filename, "mp4", "video/mp4", inline=preview)


STREAM_MIME = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
    ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".aac": "audio/aac", ".opus": "audio/opus",
    ".ogg": "audio/ogg", ".oga": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".gif": "image/gif",
}


@app.get("/stream")
def stream(url: str, filename: str = "file"):
    """Proxy a direct media URL to the client with no temp staging and no ffmpeg.

    Used for progressive video and audio-only tracks so the client downloads at
    source speed instead of a full staged/re-encoded round trip.
    """
    if not media_origin(url):
        raise HTTPException(400, "Invalid media URL.")
    safe_name = re.sub(r'[\\/:*?"<>|\r\n]', "_", filename)[:120] or "file"
    ext = os.path.splitext(safe_name)[1].lower() or ".mp4"
    mime = STREAM_MIME.get(ext, "application/octet-stream")

    opener = build_opener(HTTPRedirectHandler())
    cookie_path = ensure_cookie_file()
    if cookie_path:
        try:
            jar = MozillaCookieJar(cookie_path)
            jar.load(ignore_discard=True, ignore_expires=True)
            opener.add_handler(HTTPCookieProcessor(jar))
        except Exception:
            pass
    req = MediaRequest(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.youtube.com/"})
    try:
        resp = opener.open(req, timeout=30)
    except HTTPError as exc:
        raise HTTPException(502, f"The media host returned HTTP {exc.code}. Extract a fresh link.") from None
    except (URLError, TimeoutError, OSError):
        raise HTTPException(502, "Could not reach the media source. Try again.") from None

    def iter_chunks():
        try:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                yield chunk
        finally:
            resp.close()

    headers = {"Content-Disposition": f"attachment; filename=\"{safe_name}\""}
    length = resp.headers.get("Content-Length")
    if length and length.isdigit():
        headers["Content-Length"] = length
    return StreamingResponse(iter_chunks(), media_type=mime, headers=headers)


AUDIO_EXTENSIONS = {"m4a", "mp3", "aac", "opus", "wav", "ogg", "flac", "weba", "mka"}


def is_manifest(fmt):
    return "m3u8" in (fmt.get("protocol") or "") or ".m3u8" in urlsplit(fmt["url"]).path.lower()


class InstagramPhotos:
    """Keep stills in yt-dlp's post and Story results, which normally skip photos."""

    def _extract_product_media(self, product_media):
        media = super()._extract_product_media(product_media)
        if product_media.get("media_type") == 1 and not media.get("formats"):
            image = max(media.get("thumbnails") or [], key=lambda t: t.get("width") or 0, default=None)
            if image:
                # Mark the still explicitly so a video's poster is never offered as the post.
                media["photo"] = image
                media["formats"] = [{"url": image["url"], "ext": "jpg", "format_id": "photo"}]
        return media


class InstagramPostPhotosIE(InstagramPhotos, InstagramIE):
    pass


class InstagramStoryPhotosIE(InstagramPhotos, InstagramStoryIE):
    pass


def build_media(info, platform, base_url):
    media_id = str(info.get("id") or "media")
    if platform == "instagram" and info.get("photo"):
        photo = info["photo"]
        path = urlsplit(photo["url"]).path
        ext = os.path.splitext(path)[1].lower().lstrip(".")
        size = f"{photo['width']} × {photo['height']}" if photo.get("width") and photo.get("height") else "Original"
        return {"id": media_id, "platform": platform, "title": info.get("description") or "Instagram photo",
                "author": info.get("uploader") or info.get("channel") or "Instagram",
                "thumbnail": photo["url"], "videoUrl": None,
                "downloadOptions": [{"type": "image", "label": "Photo", "quality": size,
                                     "format": ext if ext in ("jpg", "jpeg", "webp", "png", "avif") else "jpg",
                                     "url": photo["url"]}]}
    audio, combined, silent = [], [], []
    for fmt in info.get("formats") or [info]:
        url = fmt.get("url") or ""
        ext = (fmt.get("ext") or "").lower()
        vc, ac = fmt.get("vcodec"), fmt.get("acodec")
        if (not url.startswith(("https://", "http://")) or fmt.get("has_drm")
                or ext in {"mhtml", "jpg", "png", "webp", "gif", "mpd"}
                or fmt.get("protocol") not in (None, "http", "https", "m3u8", "m3u8_native")
                or (vc == "none" and ac == "none")):
            continue
        if is_manifest(fmt) and not media_origin(url):
            continue
        audio_hint = ext in AUDIO_EXTENSIONS or "audio" in str(fmt.get("format_id")).lower()
        if vc == "none" or (ac != "none" and not vc and not fmt.get("height") and not fmt.get("width") and audio_hint):
            audio.append(fmt)
        elif ac == "none":
            silent.append(fmt)
        else:
            combined.append(fmt)

    def size(fmt):
        return format_bytes(fmt.get("filesize") or fmt.get("filesize_approx"))

    def rank(fmt):
        return (fmt.get("height") or 0, not is_manifest(fmt), fmt.get("ext") == "mp4", fmt.get("tbr") or 0)

    combined.sort(key=rank, reverse=True)
    best_audio = max(audio, key=lambda f: (f.get("language_preference") or 0, not is_manifest(f),
                                           f.get("abr") or f.get("tbr") or 0), default=None)
    # Prefer an AAC (M4A) track for muxing so /mux can copy it instead of re-encoding.
    aac_audio = next((f for f in audio if (f.get("ext") or "").lower() == "m4a"), None)
    pair_source = aac_audio or best_audio
    source = best_audio or (combined[0] if combined else None)
    options = []
    seen = set()
    for fmt in combined + sorted(silent, key=rank, reverse=True):
        height = fmt.get("height")
        if height in seen:
            continue
        quality = f"{height}p" if height else "Original"
        url = fmt["url"]
        ext = fmt.get("ext") or "mp4"
        video_only = fmt.get("acodec") == "none"
        pair = pair_source if video_only and pair_source and media_origin(pair_source["url"]) and media_origin(url) else None
        if platform == "youtube" and ((video_only and not pair) or not media_origin(url)):
            continue
        progressive = (platform == "youtube" and not video_only and not is_manifest(fmt)
                      and media_origin(url) and fmt.get("vcodec") not in (None, "none"))
        processed = False
        if progressive:
            processed = True
            params = {"url": url, "filename": f"{platform}_{media_id}_{quality}.{ext}"}
            url = f"{base_url}/stream?{urlencode(params)}"
        else:
            processed = platform == "youtube" or bool(pair) or is_manifest(fmt)
            if processed:
                params = {"video_url": url, "filename": f"{platform}_{media_id}_{quality}.mp4"}
                if platform == "youtube":
                    params["require_audio"] = "1"
                if pair:
                    params["audio_url"] = pair["url"]
                url = f"{base_url}/mux?{urlencode(params)}"
                ext = "mp4"
        has_audio = bool(pair) or not video_only
        seen.add(height)
        options.append({"type": "video", "label": f"{quality} Video" if has_audio else f"{quality} Video Only",
                        "quality": quality, "format": ext, "url": url, "hasAudio": has_audio,
                        "sizeEstimate": None if processed else size(fmt)})

    options.sort(key=lambda opt: int(opt["quality"][:-1]) if opt["quality"].endswith("p") else 0, reverse=True)
    preview = next((f["url"] for f in combined if not is_manifest(f)), None)
    if source:
        url = source["url"]
        ext = (source.get("ext") or "m4a").lower()
        if ext == "mp4":
            ext = "m4a"
        transcode = not best_audio or is_manifest(source)
        if transcode:
            ext = "mp3"
        if transcode:
            if media_origin(url):
                params = {"url": url, "format": "mp3", "filename": f"{platform}_{media_id}_audio.mp3"}
                url = f"{base_url}/audio?{urlencode(params)}"
            else:
                url = None
        elif media_origin(url):
            params = {"url": url, "filename": f"{platform}_{media_id}_audio.{ext}"}
            url = f"{base_url}/stream?{urlencode(params)}"
        if url:
            bitrate = source.get("abr") or source.get("tbr")
            options.append({"type": "audio", "label": "Audio Only", "format": ext, "url": url,
                            "quality": f"{round(bitrate)} kbps" if bitrate and not transcode else None,
                            "sizeEstimate": None if transcode else size(source)})
    if not options:
        if platform == "youtube" and silent:
            raise HTTPException(422, "YouTube did not provide a soundtrack for this video.")
        raise HTTPException(422, "No downloadable video or audio tracks were found.")
    return {"id": media_id, "title": info.get("title") or "Saved media",
            "author": info.get("uploader") or info.get("channel") or info.get("creator") or "Creator",
            "thumbnail": info.get("thumbnail") or "", "duration": info.get("duration"),
            "platform": platform, "videoUrl": preview, "downloadOptions": options}


@app.api_route("/extract", methods=["GET", "POST"])
async def extract_media(request: Request, url: str = Query(None)):
    target_url = url
    if not target_url and request.method == "POST":
        try:
            body = await request.json()
            target_url = body.get("url")
        except Exception:
            pass

    if not isinstance(target_url, str) or not target_url.startswith(("https://", "http://")):
        raise HTTPException(400, "Please enter a valid media URL.")
    return await run_in_threadpool(extract_sync, target_url, str(request.base_url).rstrip("/"))


def extract_sync(target_url, base_url):
    platform = detect_platform(target_url)
    ydl_opts = {
        'quiet': True,
        'no_warnings': True,
        'skip_download': True,
        'noplaylist': True,
        'playlistend': 20 if platform == 'instagram' else 1,
        'socket_timeout': 15,
        'js_runtimes': get_js_runtimes(),
    }

    if platform in ("instagram", "youtube"):
        cookie_path = ensure_cookie_file()
        if cookie_path:
            ydl_opts["cookiefile"] = cookie_path

    if platform == "youtube":
        po_token = os.environ.get("PO_TOKEN")
        if po_token:
            ydl_opts.setdefault("extractor_args", {})["youtubelive"] = {"po_token": [po_token]}
            ydl_opts.setdefault("extractor_args", {})["youtube"] = {"po_token": [po_token]}

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            key = None
            if platform == "instagram":
                for extractor in (InstagramStoryPhotosIE, InstagramPostPhotosIE):
                    if extractor.suitable(target_url):
                        ydl.add_info_extractor(extractor())
                        key = extractor.ie_key()
                        break
            info = ydl.extract_info(target_url, download=False, ie_key=key)
            if info and "entries" in info:
                entries = [item for item in info["entries"] or [] if item]
                if platform == "instagram" and len(entries) > 1:
                    items = []
                    for entry in entries:
                        try:
                            items.append(build_media(entry, platform, base_url))
                        except HTTPException as exc:
                            if exc.status_code != 422:
                                raise
                    if items:
                        return {"success": True, "data": {**items[0], "items": items}}
                info = entries[0] if entries else None
            if not info:
                raise HTTPException(404, "Could not find media at this link.")
            if info.get("is_live"):
                raise HTTPException(422, "Wait for the live stream to finish before downloading.")
            return {"success": True, "data": build_media(info, platform, base_url)}
    except yt_dlp.utils.DownloadError as exc:
        message = re.sub(r"ERROR:\s*\[[^\]]+\]\s*", "", str(exc))
        raise HTTPException(400, message) from exc


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
