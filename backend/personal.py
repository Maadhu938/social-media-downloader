"""Run locally for media that your own signed-in account can already access."""
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from urllib.parse import urlsplit
import getpass
import shutil
import yt_dlp


SITES = {
    "instagram": ("instagram.com", "ig.me"),
    "facebook": ("facebook.com", "fb.watch", "fb.com"),
    "youtube": ("youtube.com", "youtu.be"),
    "twitter": ("twitter.com", "x.com"),
    "tiktok": ("tiktok.com",),
    "pinterest": ("pinterest.com", "pin.it"),
}


def site_for(url):
    parsed = urlsplit(url)
    if (parsed.scheme == "https" and parsed.username is None and parsed.port in (None, 443)
            and parsed.path.strip("/") and "\\" not in url and not any(c.isspace() for c in url)):
        for site, domains in SITES.items():
            if any(parsed.hostname == d or (parsed.hostname or "").endswith("." + d) for d in domains):
                return site
    raise ValueError("Use an HTTPS link to a single post on a supported platform.")


def load_session(path, site):
    # Load into memory only. Never pass a cookie file to yt-dlp for writeback.
    path = path.expanduser().resolve()
    if Path(__file__).resolve().parents[1] in path.parents:
        raise ValueError("Keep your cookie file outside the project.")
    jar = MozillaCookieJar(str(path))
    jar.load(ignore_discard=True)
    domains = SITES[site]
    cookies = [c for c in jar if any(c.domain.lstrip(".") == d or c.domain.endswith("." + d)
                                     for d in domains)]
    if not cookies:
        raise ValueError("No current cookies for this platform in the selected file.")
    return cookies


class Quiet:
    def debug(self, *_): pass
    def warning(self, *_): pass
    def error(self, *_): pass


def main():
    print("Personal downloads only. Use a post you can view and have permission to save.")
    url = getpass.getpass("Post URL (hidden): ").strip()
    site = site_for(url)
    path = Path(input(f"Path to your {site} Netscape cookie file: ").strip().strip('"'))
    cookies = load_session(path, site)
    mode = input("Video with sound [V] or audio only [A]? ").strip().lower()
    if mode not in ("v", "a", ""):
        raise ValueError("Choose V or A.")
    if not shutil.which("ffmpeg"):
        raise ValueError("Install FFmpeg and make it available on PATH.")
    folder = Path.home() / "Downloads" / "ClipHarbor"
    options = {
        "logger": Quiet(), "quiet": True, "noplaylist": True, "playlistend": 1,
        "overwrites": False, "restrictfilenames": True,
        "outtmpl": str(folder / (site + "_%(id)s.%(ext)s")),
        "format": "bestaudio/best" if mode == "a" else
                  "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/bestvideo+bestaudio/best",
        "match_filter": lambda info, *, incomplete=False: "Live video" if info.get("is_live") else None,
    }
    if mode == "a":
        options["postprocessors"] = [{"key":"FFmpegExtractAudio", "preferredcodec":"mp3"}]
    print("Requesting media locally…")
    with yt_dlp.YoutubeDL(options) as client:
        for cookie in cookies:
            client.cookiejar.set_cookie(cookie)
        result = client.extract_info(url, download=True)
        if not result:
            raise ValueError("No supported media available.")
    print("Check", folder)


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        print("Canceled.")
    except Exception:
        print("Could not save. Check the link, cookie file, account access and FFmpeg. "
              "Some private posts and formats are unsupported.")
        raise SystemExit(1)
