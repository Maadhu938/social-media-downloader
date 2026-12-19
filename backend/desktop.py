"""Opt-in, loopback-only processor for the ClipHarbor website."""
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool
import uvicorn

from .main import audio_only, mux_streams, youtube_file_size


SITE = "https://clipharbor.maadhuapps.tech"
PORT = 18798
app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=[SITE], allow_methods=["POST"],
                   allow_headers=["Content-Type"])


def validate_track(url):
    if not isinstance(url, str) or len(url) > 8192:
        raise HTTPException(400, "Invalid track.")
    try:
        parsed = urlsplit(url)
        if (parsed.scheme == "https" and parsed.path == "/videoplayback"
                and parsed.port in (None, 443) and 0 < youtube_file_size(url) <= 4 * 1024**3):
            return url
    except ValueError:
        pass
    raise HTTPException(400, "Local saving needs a direct, finite YouTube track.")


@app.post("/save")
async def save(request: Request):
    if (request.headers.get("origin") != SITE or
            request.headers.get("host") != f"127.0.0.1:{PORT}" or
            request.headers.get("content-type") != "application/json"):
        raise HTTPException(403, "Open ClipHarbor to save a track.")
    if not 0 < int(request.headers.get("content-length", "0")) <= 20000:
        raise HTTPException(413, "Invalid request size.")
    data = await request.json()
    source = validate_track(data.get("source"))
    if data.get("type") == "audio":
        return await run_in_threadpool(audio_only, source, "audio", data.get("format"))
    if data.get("type") != "video":
        raise HTTPException(400, "Choose video or audio.")
    audio = validate_track(data["audio"]) if data.get("audio") else None
    return await run_in_threadpool(mux_streams, source, audio, "video", True)


if __name__ == "__main__":
    print(f"Open {SITE}/#desktop and keep this window open. Press Ctrl+C to stop.")
    uvicorn.run(app, host="127.0.0.1", port=PORT, access_log=False)
