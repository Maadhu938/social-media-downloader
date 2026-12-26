"""
ClipHarbor yt-dlp Micro-Backend
Media extraction and track muxing with yt-dlp and FFmpeg.
Includes support for authenticated sessions (cookies) and DASH stream muxing.
"""

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse, Response
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from http.cookiejar import Cookie, CookieJar, LoadError
import yt_dlp
from yt_dlp.cookies import YoutubeDLCookieJar
from yt_dlp.extractor.instagram import InstagramIE, InstagramStoryIE
import os
import io
import re
import copy
import json
import time
import shutil
import tempfile
import secrets
import threading
import subprocess
import logging
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request as MediaRequest, build_opener, HTTPCookieProcessor
from urllib.error import HTTPError, URLError
from http.client import HTTPException as HTTPClientError

if __package__:
    from .live import open_live
else:
    from live import open_live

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


@lru_cache(maxsize=1)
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


@lru_cache(maxsize=1)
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

INSTAGRAM_DOMAINS = [".instagram.com"]
YOUTUBE_DOMAINS = [".youtube.com"]  # Raw cookie headers have no permission to cross domains.
COOKIE_ATTRS = {"path", "domain", "expires", "max-age", "samesite", "httponly", "secure", "priority", "partitioned"}
PLATFORM_COOKIE_ROOTS = {
    "instagram": ("instagram.com",),
    "youtube": ("youtube.com", "youtubei.googleapis.com", "googlevideo.com", "youtubekids.com", "google.com"),
}
SECRET_ERROR_PATTERN = re.compile(
    r"invalid\s+netscape|netscape\s+format|cookies?\s*file|cookies?\.txt|skipping\s+cookie|"
    r"loaderror|sessionid|csrftoken|ds_user_id|sapisid|__secure-|login_info|po_token|"
    r"x-rapidapi-key|rapidapi|api[_-]?key|authorization|bearer\s+|set-cookie|client[_-]?secret|"
    r"password|/tmp/|/app/|\\t(?:TRUE|FALSE)\\t|\t(?:TRUE|FALSE)\t",
    re.I,
)


class _QuietLogger:
    """Prevent yt-dlp from dumping raw cookie lines, headers, or signed URLs to logs."""
    def debug(self, *_args, **_kwargs):
        pass

    def warning(self, *_args, **_kwargs):
        pass

    def error(self, *_args, **_kwargs):
        pass


def redact_secrets(text: str) -> str:
    """Redact credentials, cookie data, file paths, and signed URLs before logging."""
    cleaned = str(text or "")
    cleaned = re.sub(r"https?://\S+|[^\s]*[?&]\S+", "[url-redacted]", cleaned)
    cleaned = re.sub(r"[^\r\n]*(?:\t|\\t)(?:TRUE|FALSE)(?:\t|\\t)[^\r\n]*", "[cookie-line-redacted]", cleaned)
    cleaned = re.sub(
        r"(?i)\b(sessionid|csrftoken|ds_user_id|rur|mid|ig_did|sapisid|hsid|ssid|sid|login_info|"
        r"po_token|authorization|bearer|cookie|set-cookie|api[_-]?key|rapidapi[_-]?key|secret|"
        r"token|sig|signature|password|__secure-[\w-]+)\s*[:=]\s*[^\s;,&'\"]+",
        r"\1=[redacted]",
        cleaned,
    )
    cleaned = re.sub(r"/(?:tmp|app|var|home|etc|root|usr)/\S+|[A-Za-z]:\\[^\s'\"]+", "[path-redacted]", cleaned)
    cleaned = re.sub(r"\S{48,}", "[redacted]", cleaned)
    return cleaned[:400]


def _clean_cookie_field(value: str) -> str:
    return re.sub(r"[\r\n\t\x00]+", "", str(value or "")).strip()


def _normalize_cookie_domain(domain: str, include_subdomains: bool | None = None) -> str:
    cleaned = _clean_cookie_field(domain).lower()
    if not cleaned:
        return ""
    if include_subdomains is True and not cleaned.startswith("."):
        cleaned = "." + cleaned
    elif include_subdomains is False and cleaned.startswith("."):
        cleaned = cleaned.lstrip(".")
    return cleaned


def _domain_matches_platform(domain: str, platform: str) -> bool:
    roots = PLATFORM_COOKIE_ROOTS.get(platform)
    if not roots:
        return True
    host = domain.lstrip(".").lower()
    return any(host == root or host.endswith("." + root) for root in roots)


def _unescape_if_literal_netscape(raw: str) -> str:
    if "\t" not in raw and ("\\tTRUE\\t" in raw or "\\tFALSE\\t" in raw or raw.startswith("# Netscape") and "\\n" in raw):
        return raw.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\t", "\t")
    return raw


def _parse_netscape_lines(raw: str) -> list[tuple[str, str, str, bool]]:
    """Parse Netscape cookie lines into sanitized (name, value, domain, secure) tuples."""
    entries = []
    text = _unescape_if_literal_netscape(raw)
    for line in text.splitlines():
        if line.startswith("#HttpOnly_"):
            line = line[len("#HttpOnly_"):]
        stripped = line.strip()
        if not stripped or stripped.startswith(("#", "$")):
            continue
        parts = stripped.split("\t")
        if len(parts) < 6:
            continue
        if len(parts) == 6:
            parts.append("")
        raw_domain, raw_include, _path, raw_secure, _expiry, raw_name, raw_value = parts[:7]
        include_flag = raw_include.strip().upper() == "TRUE" if raw_include.strip() else None
        domain = _normalize_cookie_domain(raw_domain, include_flag)
        name = _clean_cookie_field(raw_name)
        value = _clean_cookie_field(raw_value)
        if not domain or not name:
            continue
        entries.append((name, value, domain, raw_secure.strip().upper() == "TRUE"))
    return entries


def _parse_env_cookies(
    env_val: str,
    fallback_domains: list[str],
    *,
    allow_bare_sessionid: bool = True,
) -> list[tuple[str, str, str, bool]]:
    """Parse an env cookie string into sanitized (name, value, domain, secure) tuples."""
    env_val = _unescape_if_literal_netscape((env_val or "").strip())
    if not env_val:
        return []

    entries: list[tuple[str, str, str, bool]] = []

    # Netscape format: already carries real domains
    if env_val.startswith("# Netscape") or env_val.startswith("#HttpOnly_") or "\tTRUE\t" in env_val or "\tFALSE\t" in env_val:
        entries.extend(_parse_netscape_lines(env_val))
        if entries:
            return entries

    # JSON format from browser extensions: preserve each cookie's domain and hostOnly flag
    if env_val.startswith("[") and env_val.endswith("]"):
        try:
            items = json.loads(env_val)
            if isinstance(items, list):
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    name = _clean_cookie_field(item.get("name") or "")
                    value = _clean_cookie_field(str(item.get("value") or "")).strip('"\' ;')
                    if not name:
                        continue
                    raw_domain = item.get("domain") or fallback_domains[0]
                    host_only = item.get("hostOnly")
                    include = (not host_only) if isinstance(host_only, bool) else None
                    domain = _normalize_cookie_domain(raw_domain, include)
                    if not domain:
                        continue
                    secure = bool(item.get("secure", True))
                    entries.append((name, value, domain, secure))
                if entries:
                    return entries
        except Exception:
            pass

    # Key-value pairs ("sessionid=...; ds_user_id=...")
    cookies_dict = {}
    if "=" in env_val:
        for part in re.split(r"[;\r\n]+", env_val):
            if "=" in part:
                k, v = part.strip().split("=", 1)
                k = _clean_cookie_field(k)
                v = _clean_cookie_field(v).strip('"\' ;')
                if k and v and k.lower() not in COOKIE_ATTRS:
                    cookies_dict[k] = v

    # Bare Instagram sessionid token
    if allow_bare_sessionid and not cookies_dict and len(env_val) > 10 and not any(c.isspace() for c in env_val):
        clean_token = _clean_cookie_field(env_val).strip('"\' ;')
        if clean_token:
            cookies_dict["sessionid"] = clean_token

    for name, value in cookies_dict.items():
        clean = value.strip('"\' ;')
        for domain in fallback_domains:
            norm_domain = _normalize_cookie_domain(domain)
            if norm_domain:
                entries.append((name, clean, norm_domain, True))
    return entries


def _format_netscape_line(
    name: str,
    value: str,
    domain: str,
    secure: bool,
    expiry: int,
    path: str = "/",
) -> str | None:
    clean_domain = _clean_cookie_field(domain).lower()
    clean_name = _clean_cookie_field(name)
    clean_value = _clean_cookie_field(value)
    clean_path = _clean_cookie_field(path) or "/"
    if not clean_path.startswith("/"):
        clean_path = "/"
    if not clean_domain or not clean_name:
        return None
    # MozillaCookieJar enforces: (domain_specified == "TRUE") == domain.startswith(".")
    include_subdomains = "TRUE" if clean_domain.startswith(".") else "FALSE"
    secure_flag = "TRUE" if secure else "FALSE"
    return f"{clean_domain}\t{include_subdomains}\t{clean_path}\t{secure_flag}\t{int(expiry)}\t{clean_name}\t{clean_value}"


def _build_cookie_object(name: str, value: str, domain: str, secure: bool, expiry: int, path: str = "/") -> Cookie | None:
    clean_domain = _clean_cookie_field(domain).lower()
    clean_name = _clean_cookie_field(name)
    clean_value = _clean_cookie_field(value)
    clean_path = _clean_cookie_field(path) or "/"
    if not clean_path.startswith("/"):
        clean_path = "/"
    if not clean_domain or not clean_name:
        return None
    initial_dot = clean_domain.startswith(".")
    return Cookie(
        0, clean_name, clean_value,
        None, False,
        clean_domain, initial_dot, initial_dot,
        clean_path, False,
        bool(secure),
        int(expiry), False,
        None, None, {},
    )


def _entries_to_cookies(entries: list[tuple[str, str, str, bool]]) -> list[Cookie]:
    expiry = int(time.time()) + 31536000
    cookies = []
    for name, value, domain, secure in entries:
        cookie = _build_cookie_object(name, value, domain, secure, expiry)
        if cookie is not None:
            cookies.append(cookie)
    return cookies


_COOKIE_FILE_CACHE: dict[str, tuple[int, int, list[Cookie]]] = {}
_COOKIE_FILE_LOCK = threading.Lock()


def _load_cookies_from_file(path: str) -> list[Cookie]:
    """Load cookies from a Netscape file in memory with mtime/size caching."""
    try:
        abs_path = os.path.abspath(path)
        st = os.stat(abs_path)
        with _COOKIE_FILE_LOCK:
            cached = _COOKIE_FILE_CACHE.get(abs_path)
            if cached and cached[0] == st.st_mtime_ns and cached[1] == st.st_size:
                return [copy.copy(c) for c in cached[2]]
    except OSError:
        return []

    loaded: list[Cookie] = []
    try:
        jar = YoutubeDLCookieJar(path)
        jar.load(ignore_discard=True, ignore_expires=True)
        loaded = list(jar)
    except (LoadError, OSError, ValueError):
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                raw = f.read()
            loaded = _entries_to_cookies(_parse_netscape_lines(raw))
        except OSError:
            return []

    with _COOKIE_FILE_LOCK:
        _COOKIE_FILE_CACHE[abs_path] = (st.st_mtime_ns, st.st_size, loaded)
    return [copy.copy(c) for c in loaded]


def _write_cookie_file(entries: list[tuple[str, str, str, bool]], filename: str = "cookies.txt") -> str | None:
    """Write cookie tuples to a strictly valid Netscape file in the temp dir; returns path or None."""
    if not entries:
        return None
    expiry = int(time.time()) + 31536000
    lines = [
        "# Netscape HTTP Cookie File",
        "# http://curl.haxx.se/rfc/cookie_spec.html",
        "# This is a generated file!  Do not edit.",
        "",
    ]
    body_count = 0
    for name, value, domain, secure in entries:
        row = _format_netscape_line(name, value, domain, secure, expiry)
        if row:
            lines.append(row)
            body_count += 1
    if not body_count:
        return None
    safe_name = os.path.basename(filename) or "cookies.txt"
    target_path = os.path.join(tempfile.gettempdir(), safe_name)
    with open(target_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    try:
        os.chmod(target_path, 0o600)
    except OSError:
        pass
    return target_path


def load_cookies(platform: str | None = None) -> list[Cookie]:
    """
    Load cookies into memory, keeping YouTube (cookies.txt / YOUTUBE_COOKIE)
    and Instagram (INSTAGRAM_COOKIE / INSTAGRAM_SESSIONID) cleanly separated.
    """
    if platform is None:
        return load_cookies("instagram") + load_cookies("youtube")

    if platform == "instagram":
        ig_env = os.environ.get("INSTAGRAM_COOKIE") or os.environ.get("INSTAGRAM_SESSIONID")
        if ig_env:
            cookies = _entries_to_cookies(_parse_env_cookies(ig_env, INSTAGRAM_DOMAINS, allow_bare_sessionid=True))
            if cookies:
                return [c for c in cookies if _domain_matches_platform(c.domain, "instagram")]
        if os.path.exists("cookies.txt"):
            return [c for c in _load_cookies_from_file("cookies.txt") if _domain_matches_platform(c.domain, "instagram")]
        return []

    if platform == "youtube":
        yt_env = os.environ.get("YOUTUBE_COOKIE", "").strip()
        if yt_env:
            entries = _parse_env_cookies(yt_env, YOUTUBE_DOMAINS, allow_bare_sessionid=False)
            return [c for c in _entries_to_cookies(entries) if _domain_matches_platform(c.domain, "youtube")]
        if os.path.exists("cookies.txt"):
            yt_file_cookies = [
                c for c in _load_cookies_from_file("cookies.txt")
                if _domain_matches_platform(c.domain, "youtube") and not c.is_expired()
            ]
            if yt_file_cookies:
                return yt_file_cookies
        return []

    return []


def ensure_cookie_file(platform: str | None = None) -> str | None:
    """
    Ensures a valid Netscape-formatted cookie file exists for the given platform.
    Instagram prefers INSTAGRAM_COOKIE / INSTAGRAM_SESSIONID; YouTube prefers YOUTUBE_COOKIE then cookies.txt.
    """
    if platform == "youtube" and not os.environ.get("YOUTUBE_COOKIE") and os.path.exists("cookies.txt"):
        yt_cookies = [c for c in _load_cookies_from_file("cookies.txt") if _domain_matches_platform(c.domain, "youtube")]
        if yt_cookies:
            try:
                YoutubeDLCookieJar("cookies.txt").load(ignore_discard=True, ignore_expires=True)
                return "cookies.txt"
            except (LoadError, OSError, ValueError):
                return _write_cookie_file([(c.name, c.value or "", c.domain, bool(c.secure)) for c in yt_cookies], "cookies_youtube.txt")

    cookies = load_cookies(platform)
    if not cookies:
        return None
    filename = f"cookies_{platform}.txt" if platform in ("instagram", "youtube") else "cookies.txt"
    return _write_cookie_file([(c.name, c.value or "", c.domain, bool(c.secure)) for c in cookies], filename)


@app.api_route("/", methods=["GET", "HEAD", "OPTIONS", "POST"])
@app.api_route("/health", methods=["GET", "HEAD", "OPTIONS", "POST"])
def health_check():
    """UptimeRobot & Health Monitor Endpoint (Supports GET, HEAD, OPTIONS, POST)"""
    has_ig_cookies = bool(load_cookies("instagram"))
    has_yt_cookies = bool(load_cookies("youtube"))
    ffmpeg_bin = get_ffmpeg_binary()
    js = get_js_runtimes()
    return {
        "status": "online",
        "service": "ClipHarbor yt-dlp Engine",
        "yt_dlp_version": yt_dlp.version.__version__,
        "has_cookies": has_ig_cookies or has_yt_cookies,
        "has_instagram_cookies": has_ig_cookies,
        "has_youtube_cookies": has_yt_cookies,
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


# Keep only the extractor's non-secret request headers and domain-scoped
# CDN cookies for exact URLs issued here. Never apply a session to pasted links.
_track_contexts = {}
_track_lock = threading.Lock()


def remember_tracks(info, jar):
    now = time.monotonic()
    cdn_cookies = tuple(copy.copy(c) for c in jar if
                        c.domain.lstrip(".").lower().endswith(".googlevideo.com")
                        or c.domain.lstrip(".").lower() == "googlevideo.com")
    with _track_lock:
        for key in [key for key, item in _track_contexts.items() if item[0] <= now]:
            del _track_contexts[key]
        for fmt in info.get("formats") or []:
            url = fmt.get("url") or ""
            parsed = urlsplit(url)
            if parsed.scheme != "https" or not (parsed.hostname or "").endswith(".googlevideo.com"):
                continue
            headers = {k: v for k, v in (fmt.get("http_headers") or {}).items()
                       if k.lower() in ("user-agent", "accept", "accept-language", "origin", "referer")}
            if len(_track_contexts) >= 1024:
                _track_contexts.pop(next(iter(_track_contexts)))
            _track_contexts[url] = (now + 600, headers, cdn_cookies)


def youtube_request_context(url):
    opener = build_opener(MediaRedirect())
    headers = {"User-Agent": "Mozilla/5.0", "Referer": "https://www.youtube.com/"}
    with _track_lock:
        context = _track_contexts.get(url)
    if context and context[0] > time.monotonic():
        headers.update(context[1])
        if context[2]:
            jar = CookieJar()
            for cookie in context[2]:
                jar.set_cookie(cookie)
            opener.add_handler(HTTPCookieProcessor(jar))
    return opener, headers


STAGE_CHUNK_SIZE = 8 * 1024 * 1024
STAGE_MAX_WORKERS = 4


def _download_range_chunk(url, target, write_lock, start, end, size, deadline, cancel_event, single_full=False, buffer_start=0):
    opener, headers = youtube_request_context(url)
    offset = start
    chunk_end = end
    chunk_url = url
    while offset <= chunk_end:
        for attempt in range(3):
            if cancel_event.is_set():
                return
            if time.monotonic() >= deadline:
                cancel_event.set()
                raise HTTPException(504, "Download timed out. Try a smaller resolution.")
            req = MediaRequest(chunk_url, headers={**headers, "Range": f"bytes={offset}-{chunk_end}", "Accept-Encoding": "identity"})
            try:
                with opener.open(req, timeout=20) as response:
                    if response.status == 206:
                        if response.headers.get("Content-Range") != f"bytes {offset}-{chunk_end}/{size}":
                            cancel_event.set()
                            raise HTTPException(502, "The source returned an unexpected part of the file.")
                    elif single_full and response.status == 200 and offset == 0 and response.headers.get("Content-Length") == str(size):
                        chunk_end = size - 1
                    else:
                        cancel_event.set()
                        raise HTTPException(502, "The media host did not provide the expected file.")
                    chunk_url = response.geturl()
                    while offset <= chunk_end:
                        if cancel_event.is_set():
                            return
                        if time.monotonic() >= deadline:
                            cancel_event.set()
                            raise HTTPException(504, "Download timed out. Try a smaller resolution.")
                        part = response.read(min(chunk_end - offset + 1, 256 * 1024))
                        if not part:
                            raise EOFError
                        with write_lock:
                            target.seek(offset - buffer_start)
                            target.write(part)
                        offset += len(part)
                break
            except HTTPException:
                cancel_event.set()
                raise
            except HTTPError as exc:
                logging.getLogger("uvicorn.error").warning("Media host returned HTTP %d", exc.code)
                if exc.code in (401, 403, 410):
                    cancel_event.set()
                    raise HTTPException(502, "The media host rejected the link. Try a fresh extraction.") from None
                if attempt == 2:
                    cancel_event.set()
                    raise HTTPException(502, "The source could not deliver this track.") from None
            except (HTTPClientError, URLError, TimeoutError, ConnectionError, EOFError):
                if attempt == 2:
                    cancel_event.set()
                    raise HTTPException(502, "The media transfer was interrupted. Try again.") from None


def stage_track(url, path, size, deadline):
    # Some CDNs throttle single connections or close long reads without error.
    # Download larger files with parallel range workers and verify exact byte totals.
    write_lock = threading.Lock()
    cancel_event = threading.Event()
    if size <= STAGE_CHUNK_SIZE:
        with open(path, "wb") as target:
            _download_range_chunk(url, target, write_lock, 0, size - 1, size, deadline, cancel_event, single_full=True)
        return

    ranges = [
        (start, min(start + STAGE_CHUNK_SIZE, size) - 1)
        for start in range(0, size, STAGE_CHUNK_SIZE)
    ]
    workers = min(STAGE_MAX_WORKERS, len(ranges))
    with open(path, "w+b") as target:
        target.truncate(size)
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [
                pool.submit(_download_range_chunk, url, target, write_lock, start, end, size, deadline, cancel_event)
                for start, end in ranges
            ]
            for fut in as_completed(futures):
                try:
                    fut.result()
                except Exception:
                    cancel_event.set()
                    raise


def stage_youtube_inputs(inputs, folder):
    paths = {}
    deadline = time.monotonic() + 360
    to_stage = []
    total_size = 0
    for i, arg in enumerate(inputs):
        if arg != "-i":
            continue
        url = inputs[i + 1]
        size = youtube_file_size(url)
        if size and url not in paths:
            dest = os.path.join(folder, f"track{len(paths)}")
            paths[url] = dest
            to_stage.append((url, dest, size))
            total_size += size

    if to_stage:
        if 2 * total_size > shutil.disk_usage(folder).free:
            raise HTTPException(507, "Not enough temporary storage. Choose a smaller resolution.")
        if len(to_stage) == 1:
            stage_track(to_stage[0][0], to_stage[0][1], to_stage[0][2], deadline)
        else:
            # Stage video and audio tracks concurrently to overlap network transfer.
            with ThreadPoolExecutor(max_workers=min(2, len(to_stage))) as pool:
                futures = [pool.submit(stage_track, url, dest, size, deadline) for url, dest, size in to_stage]
                for fut in as_completed(futures):
                    fut.result()

    prepared = []
    start = 0
    for i, arg in enumerate(inputs):
        if arg != "-i":
            continue
        url = inputs[i + 1]
        if url in paths:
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
             if not re.search(r"cookie|authorization|signature=|token=|sessionid|csrftoken|ds_user_id|sapisid|__secure-|po_token|api[_-]?key|rapidapi|secret", line, re.I)]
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


# Hand completed files to the browser download manager without buffering a second
# copy in the page. Keep abandoned downloads for at most five minutes.
_ready_files = {}
_ready_lock = threading.Lock()


def delivery(response, prepare, streaming=False):
    if not prepare:
        return response
    token = secrets.token_urlsafe(24)

    def expire():
        with _ready_lock:
            unused = _ready_files.pop(token, None)
        if unused:
            unused[0].background.func()

    timer = threading.Timer(45 if streaming else 300, expire)
    timer.daemon = True
    with _ready_lock:
        _ready_files[token] = (response, timer)
    timer.start()
    if streaming:
        return {"ticket": token, "streaming": True}
    return {"ticket": token, "bytes": os.path.getsize(response.path)}


@app.get("/ready/{token}")
def ready(token: str):
    with _ready_lock:
        entry = _ready_files.pop(token, None)
    if not entry:
        raise HTTPException(410, "This download expired. Please try again.")
    response, timer = entry
    timer.cancel()
    response.headers["Cache-Control"] = "private, no-store"
    return response


def live_range(url, start, end, size, stopped):
    with io.BytesIO() as target:
        _download_range_chunk(url, target, threading.Lock(), start, end - 1, size,
                              time.monotonic() + 60, stopped, single_full=(end == size and not start),
                              buffer_start=start)
        return target.getvalue()


def live_track(url, kind):
    size = youtube_file_size(url)
    parts = urlsplit(url)
    mime = parse_qs(parts.query).get("mime", [""])[0]
    if (parts.scheme != "https" or parts.path != "/videoplayback" or not size
            or mime not in (kind + "/mp4", kind + "/webm")):
        raise HTTPException(415, "Track requires file preparation.")
    return url, size, "mov" if mime.endswith("/mp4") else "matroska"


@app.post("/live")
def start_live(url: str, audio_url: str | None = None, filename: str = "youtube"):
    """Start only finite direct tracks. A video always needs a separate soundtrack."""
    video = audio_url is not None
    tracks = [live_track(url, "video" if video else "audio")]
    if video:
        tracks.append(live_track(audio_url, "audio"))
    name = os.path.splitext(re.sub(r"[^a-zA-Z0-9_.-]", "_", filename)[:120])[0]
    name += ".mp4" if video else ".mp3"
    try:
        response = open_live(get_ffmpeg_binary(), tracks, live_range, name, video)
        return delivery(response, True, streaming=True)
    except OSError:
        raise HTTPException(503, "Live processing unavailable.") from None


@app.get("/audio")
def audio_only(url: str, filename: str = "audio.mp3", format: str = "mp3", prepare: bool = False):
    # Copy standalone YouTube tracks on the same host that obtained their signed URLs.
    # Combined sources must be demuxed, with the video explicitly excluded.
    outputs = {
        "mp3": ("audio/mpeg", ["-threads", "0", "-c:a", "libmp3lame", "-q:a", "2"]),
        "m4a": ("audio/mp4", ["-c:a", "copy", "-movflags", "+faststart"]),
        "webm": ("audio/webm", ["-c:a", "copy"]),
    }
    if format not in outputs:
        raise HTTPException(400, "Unsupported audio format.")
    mime, codec = outputs[format]
    return delivery(render_file(ffmpeg_input(url), ["-map", "0:a:0", "-vn", *codec], filename, format, mime), prepare)


@app.get("/mux")
def mux_streams(video_url: str, audio_url: str | None = None, filename: str = "video.mp4",
                require_audio: bool = False, preview: bool = False, prepare: bool = False):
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
    audio_codec = ["-c:a", "copy"] if copy_aac else ["-threads", "0", "-c:a", "aac", "-b:a", "192k"]
    output = ["-abort_on", "empty_output_stream", "-map", "0:v:0", "-map", audio_map,
              "-c:v", "copy", *audio_codec, "-avoid_negative_ts", "make_zero",
              "-shortest", "-movflags", "+faststart"]
    if preview:
        output.extend(["-t", "45"])
    return delivery(render_file(inputs, output, filename, "mp4", "video/mp4", inline=preview), prepare and not preview)


STREAM_MIME = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
    ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".aac": "audio/aac", ".opus": "audio/opus",
    ".ogg": "audio/ogg", ".oga": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac",
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".gif": "image/gif",
}


@app.head("/stream")
def check_stream(url: str, filename: str = "file"):
    return stream(url, filename, probe=True)


@app.get("/stream")
def stream(url: str, filename: str = "file", probe: bool = False):
    """Proxy a direct media URL to the client with no temp staging and no ffmpeg.

    Used for progressive video and audio-only tracks so the client downloads at
    source speed instead of a full staged/re-encoded round trip.
    """
    if not media_origin(url):
        raise HTTPException(400, "Invalid media URL.")
    safe_name = re.sub(r'[\\/:*?"<>|\r\n]', "_", filename)[:120] or "file"
    ext = os.path.splitext(safe_name)[1].lower() or ".mp4"
    mime = STREAM_MIME.get(ext, "application/octet-stream")

    youtube = media_origin(url) == "https://www.youtube.com/"
    if youtube:
        opener, request_headers = youtube_request_context(url)
    else:
        opener = build_opener(HTTPRedirectHandler())
        request_headers = {"User-Agent": "Mozilla/5.0", "Referer": media_origin(url)}
        if detect_platform(url) == "instagram":
            jar = CookieJar()
            for cookie in load_cookies("instagram"):
                jar.set_cookie(cookie)
            opener.add_handler(HTTPCookieProcessor(jar))
    req = MediaRequest(url, headers=request_headers)
    try:
        resp = opener.open(req, timeout=30)
    except HTTPError as exc:
        raise HTTPException(502, f"The media host returned HTTP {exc.code}. Extract a fresh link.") from None
    except (URLError, TimeoutError, OSError):
        raise HTTPException(502, "Could not reach the media source. Try again.") from None

    length = resp.headers.get("Content-Length", "")
    actual = resp.headers.get("Content-Type", "").split(";")[0].lower()
    if ext == ".webm" and actual == "audio/webm":
        mime = actual
    expected = youtube_file_size(url)
    if youtube and (resp.status != 200 or actual != mime or length == "0"
                    or (expected and length and length != str(expected))):
        resp.close()
        raise HTTPException(502, "The source returned an incomplete or unexpected track.")
    if probe:
        try:
            if not resp.read(1):
                raise HTTPException(502, "Empty media response.")
            return Response(status_code=204, media_type=mime, headers={"Cache-Control": "no-store"})
        finally:
            resp.close()

    def iter_chunks():
        try:
            while True:
                chunk = resp.read(512 * 1024)
                if not chunk:
                    break
                yield chunk
        finally:
            resp.close()

    headers = {"Content-Disposition": f"attachment; filename=\"{safe_name}\""}
    if expected:
        length = str(expected)
    if length and length.isdigit():
        headers["Content-Length"] = length
    return StreamingResponse(iter_chunks(), media_type=mime, headers=headers)


AUDIO_EXTENSIONS = {"m4a", "mp3", "aac", "opus", "wav", "ogg", "flac", "weba", "mka"}


def is_manifest(fmt):
    return "m3u8" in (fmt.get("protocol") or "") or ".m3u8" in urlsplit(fmt["url"]).path.lower()


def _is_instagram_host(host: str) -> bool:
    clean = (host or "").lower().rstrip(".")
    return clean == "ig.me" or clean == "instagram.com" or clean.endswith(".instagram.com")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _normalize_instagram_url(url: str) -> str:
    """Normalize mobile/story Instagram URLs and resolve /share/ redirects safely."""
    current = url
    for _ in range(5):
        parts = urlsplit(current)
        if parts.scheme not in ("http", "https") or not _is_instagram_host(parts.hostname or ""):
            return url
        host = (parts.hostname or "").lower()
        path = parts.path
        if host == "m.instagram.com":
            host = "www.instagram.com"
        # Strip _{userId} suffix that Instagram occasionally appends to story IDs.
        path = re.sub(r"^(/stories/(?!highlights/)[\w.]+/\d+)_\d+(?=/|$)", r"\1", path, flags=re.I)
        current = f"{parts.scheme}://{host}{path}" + (f"?{parts.query}" if parts.query else "")

        is_short = host.endswith("ig.me") or bool(re.match(r"^/(?:share|s)(?:/|$)", path, re.I))
        if not is_short:
            return current

        opener = build_opener(_NoRedirect())
        next_url = None
        for method in ("HEAD", "GET"):
            req = MediaRequest(
                current,
                method=method,
                headers={"User-Agent": "Mozilla/5.0", "Accept": "text/html,*/*;q=0.8"},
            )
            try:
                resp = opener.open(req, timeout=5)
                resp.close()
                return current
            except HTTPError as exc:
                location = exc.headers.get("Location") if exc.headers else None
                exc.close()
                if location and 300 <= exc.code < 400:
                    candidate = urljoin(current, location)
                    cand_parts = urlsplit(candidate)
                    if cand_parts.scheme in ("http", "https") and _is_instagram_host(cand_parts.hostname or ""):
                        next_url = candidate
                        break
                    return current
                if method == "HEAD" and exc.code in (400, 403, 405):
                    continue
                return current
            except (HTTPClientError, URLError, TimeoutError, OSError):
                if method == "HEAD":
                    continue
                return current
        if not next_url:
            return current
        current = next_url
    return current


def _extract_instagram_story_via_api(story_id: str, username: str, cookies: list[Cookie]) -> dict | None:
    """Fetch a single Instagram story via mobile media info API when page scraping hits a login wall."""
    if not story_id.isdigit() or not cookies:
        return None
    jar = CookieJar()
    csrf = ""
    for cookie in cookies:
        jar.set_cookie(cookie)
        if cookie.name.lower() == "csrftoken" and cookie.value:
            csrf = cookie.value
    opener = build_opener(HTTPCookieProcessor(jar))
    headers = {
        "User-Agent": "Instagram 275.0.0.27.98 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; cheetah; cheetah; en_US; 458649479)",
        "Accept": "*/*",
        "X-IG-App-ID": "936619743392459",
        "X-IG-WWW-Claim": "0",
        "Referer": "https://www.instagram.com/",
    }
    if csrf:
        headers["X-CSRFToken"] = csrf
    try:
        req = MediaRequest(f"https://i.instagram.com/api/v1/media/{story_id}/info/", headers=headers)
        with opener.open(req, timeout=8) as resp:
            if resp.status != 200:
                return None
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except Exception:
        return None

    item = (payload.get("items") or [None])[0]
    if not isinstance(item, dict):
        return None
    user = item.get("user") or {}
    if user.get("is_private") or item.get("audience") == "besties":
        return None
    if username and user.get("username") and user["username"].lower() != username.lower():
        return None
    expiring_at = item.get("expiring_at")
    if isinstance(expiring_at, (int, float)) and expiring_at < time.time():
        return None

    candidates = [c for c in ((item.get("image_versions2") or {}).get("candidates") or []) if isinstance(c, dict) and c.get("url")]
    best_img = max(candidates, key=lambda t: t.get("width") or 0, default=None)
    videos = [v for v in (item.get("video_versions") or []) if isinstance(v, dict) and v.get("url")]
    title = (item.get("caption") or {}).get("text") or "Instagram Story"
    uploader = user.get("username") or username or "Instagram"
    if videos:
        formats = [
            {
                "url": v["url"],
                "ext": "mp4",
                "width": v.get("width"),
                "height": v.get("height"),
                "acodec": "none" if item.get("has_audio") is False else None,
            }
            for v in videos
        ]
        return {
            "id": str(item.get("pk") or story_id),
            "title": title,
            "uploader": uploader,
            "thumbnail": best_img["url"] if best_img else "",
            "duration": item.get("video_duration"),
            "formats": formats,
        }
    if best_img and item.get("media_type") != 2:
        return {
            "id": str(item.get("pk") or story_id),
            "description": title,
            "uploader": uploader,
            "photo": best_img,
            "formats": [{"url": best_img["url"], "ext": "jpg", "format_id": "photo"}],
        }
    return None


class InstagramPhotos:
    """Keep stills in yt-dlp's post and Story results, which normally skip photos."""

    def _extract_product_media(self, product_media):
        media = super()._extract_product_media(product_media)
        if product_media.get("media_type") == 1 and not media.get("formats"):
            thumbs = media.get("thumbnails") or [
                c for c in ((product_media.get("image_versions2") or {}).get("candidates") or [])
                if isinstance(c, dict) and c.get("url")
            ]
            image = max(thumbs, key=lambda t: t.get("width") or 0, default=None)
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
    audio_rank = lambda f: (
        not is_manifest(f),
        f.get("language_preference") if f.get("language_preference") is not None else -1,
        f.get("abr") or f.get("tbr") or 0,
    )
    best_audio = max(audio, key=audio_rank, default=None)
    # Prefer the best AAC (M4A) track for muxing so /mux can copy it instead of re-encoding.
    aac_audio = max((f for f in audio if (f.get("ext") or "").lower() == "m4a"), key=audio_rank, default=None)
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
                      and fmt.get("acodec") and fmt.get("vcodec") not in (None, "none") and ext == "mp4")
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
                        "instant": bool(progressive), "sizeEstimate": size(fmt) if progressive or not processed else None})

    options.sort(key=lambda opt: int(opt["quality"][:-1]) if opt["quality"].endswith("p") else 0, reverse=True)
    preview = next((f["url"] for f in combined if not is_manifest(f)), None)
    sources = [source] if source else []
    if platform == "youtube" and best_audio:
        # Keep the best native track in each container, without transcoding.
        sources = []
        containers = set()
        for track in sorted(audio, key=audio_rank, reverse=True):
            container = track.get("ext")
            if container == "mp4":
                container = "m4a"
            if container in ("m4a", "webm") and container not in containers and not is_manifest(track) and media_origin(track["url"]):
                sources.append(track)
                containers.add(container)
        sources = sources or [best_audio]
    for source in sources:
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


def safe_extraction_error(exc: Exception) -> HTTPException:
    """Log redacted diagnostics and return a safe error with zero secrets or paths."""
    raw = str(exc or "")
    logging.getLogger("uvicorn.error").warning(
        "Extraction failed (%s): %s", type(exc).__name__, redact_secrets(raw)
    )
    if isinstance(exc, LoadError) or SECRET_ERROR_PATTERN.search(raw):
        return HTTPException(502, "Server authentication configuration error. Please try again later.")
    if re.search(r"private video|private account|age[- ]restrict|certain audiences|subscribers-only|this content isn't available|only available for registered users", raw, re.I):
        return HTTPException(400, "This content is private or restricted by the source.")
    if re.search(r"sign in to confirm|not a bot|cookies-from-browser|login required|requires authentication|empty media response|rate[- ]limit", raw, re.I):
        return HTTPException(400, "This platform requires verification or temporarily limited this request. Try again later or use a different link.")
    if re.search(r"video unavailable|not found|does not exist|has been removed|deleted|\b404\b|unsupported url", raw, re.I):
        return HTTPException(404, "Could not find media at this link.")
    return HTTPException(400, "Could not extract media from this link. Check that the link is public and try again.")


_EXTRACT_CACHE: dict[tuple[str, str, str], tuple[float, dict]] = {}
_EXTRACT_CACHE_LOCK = threading.Lock()
_EXTRACT_CACHE_TTL = 120.0
_EXTRACT_CACHE_MAX = 64


def _min_signed_expiry(payload: dict) -> float | None:
    """Inspect signed URL expire timestamps so cached results never serve expired links."""
    earliest = None
    items = [payload.get("data", {})]
    if isinstance(items[0], dict) and isinstance(items[0].get("items"), list):
        items.extend(items[0]["items"])
    for item in items:
        if not isinstance(item, dict):
            continue
        for opt in item.get("downloadOptions") or []:
            if not isinstance(opt, dict):
                continue
            raw_url = opt.get("url") or ""
            for candidate in (raw_url, *parse_qs(urlsplit(raw_url).query).get("url", []),
                              *parse_qs(urlsplit(raw_url).query).get("video_url", []),
                              *parse_qs(urlsplit(raw_url).query).get("audio_url", [])):
                exp = parse_qs(urlsplit(candidate).query).get("expire", [""])[0]
                if exp.isdigit():
                    ts = float(exp)
                    earliest = ts if earliest is None else min(earliest, ts)
    return earliest


def _get_cached_extract(key: tuple[str, str, str]) -> dict | None:
    now = time.time()
    with _EXTRACT_CACHE_LOCK:
        entry = _EXTRACT_CACHE.get(key)
        if not entry:
            return None
        expires_at, payload = entry
        if now >= expires_at:
            _EXTRACT_CACHE.pop(key, None)
            return None
        return copy.deepcopy(payload)


def _set_cached_extract(key: tuple[str, str, str], payload: dict) -> None:
    now = time.time()
    expires_at = now + _EXTRACT_CACHE_TTL
    signed_exp = _min_signed_expiry(payload)
    if signed_exp is not None:
        if signed_exp <= now + 60:
            return
        expires_at = min(expires_at, signed_exp - 60)
    with _EXTRACT_CACHE_LOCK:
        if len(_EXTRACT_CACHE) >= _EXTRACT_CACHE_MAX:
            oldest = min(_EXTRACT_CACHE.items(), key=lambda kv: kv[1][0])[0]
            _EXTRACT_CACHE.pop(oldest, None)
        _EXTRACT_CACHE[key] = (expires_at, copy.deepcopy(payload))


def extract_sync(target_url, base_url):
    platform = detect_platform(target_url)
    if platform == "instagram":
        target_url = _normalize_instagram_url(target_url)
    story_match = (
        re.match(r"^https?://(?:www\.)?instagram\.com/stories/(?!highlights/)([\w.]+)/(\d+)(?:/|$)", target_url, re.I)
        if platform == "instagram" else None
    )
    is_story = platform == "instagram" and "/stories/" in target_url.lower()
    is_unresolved_share = platform == "instagram" and bool(re.match(r"^/(?:share|s)(?:/|$)", urlsplit(target_url).path, re.I))
    cache_key = (platform, target_url, base_url)
    if not is_story and not is_unresolved_share:
        cached = _get_cached_extract(cache_key)
        if cached is not None:
            return cached

    ydl_opts = {
        'quiet': True,
        'no_warnings': True,
        'no_color': True,
        'logger': _QuietLogger(),
        'skip_download': True,
        'noplaylist': True,
        'playlistend': 20 if platform == 'instagram' else 1,
        'socket_timeout': 10,
        'retries': 2,
        'extractor_retries': 2,
        'writesubtitles': False,
        'writeautomaticsub': False,
        'getcomments': False,
        'js_runtimes': get_js_runtimes(),
    }

    cookies = load_cookies(platform) if platform in ("instagram", "youtube") else []

    if platform == "youtube":
        yt_args = ydl_opts.setdefault("extractor_args", {}).setdefault("youtube", {})
        yt_args["skip"] = ["translated_subs"]
        # Keep the standard watch-page data, including the current session context.
        ydl_opts["extractor_retries"] = 0
        po_token = os.environ.get("PO_TOKEN")
        if po_token:
            ydl_opts["extractor_args"]["youtubelive"] = {"po_token": [po_token]}
            yt_args["po_token"] = [po_token]

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            # Load cookies directly into memory so yt-dlp never fails on/overwrites a shared cookie file.
            for cookie in cookies:
                ydl.cookiejar.set_cookie(cookie)
            key = None
            if platform == "instagram":
                for extractor in (InstagramStoryPhotosIE, InstagramPostPhotosIE):
                    if extractor.suitable(target_url):
                        ydl.add_info_extractor(extractor())
                        key = extractor.ie_key()
                        break
            info = None
            story_exc = None
            try:
                info = ydl.extract_info(target_url, download=False, ie_key=key)
            except yt_dlp.utils.DownloadError as exc:
                if not story_match:
                    raise
                story_exc = exc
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
                        result = {"success": True, "data": {**items[0], "items": items}}
                        if not is_story and not is_unresolved_share:
                            _set_cached_extract(cache_key, result)
                        return result
                info = entries[0] if entries else None
            if not info and story_match:
                info = _extract_instagram_story_via_api(story_match.group(2), story_match.group(1), cookies)
            if not info and story_exc is not None:
                raise story_exc
            if not info:
                raise HTTPException(404, "Could not find media at this link.")
            if info.get("is_live"):
                raise HTTPException(422, "Wait for the live stream to finish before downloading.")
            result = {"success": True, "data": build_media(info, platform, base_url)}
            if platform == "youtube":
                remember_tracks(info, ydl.cookiejar)
            if not is_story and not is_unresolved_share:
                _set_cached_extract(cache_key, result)
            return result
    except HTTPException:
        raise
    except (yt_dlp.utils.DownloadError, LoadError) as exc:
        raise safe_extraction_error(exc) from None
    except Exception as exc:
        raise safe_extraction_error(exc) from None


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    uvicorn.run("main:app", host="0.0.0.0", port=port, reload=True)
