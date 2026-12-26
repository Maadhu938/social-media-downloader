"""Bounded, ordered input for FFmpeg and browser-native fragmented MP4 / MP3."""
import os
import subprocess
import tempfile
import threading
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack

from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask


# Keep memory bounded even for multi-GB tracks on the small Render instance.
_slots = threading.BoundedSemaphore(2)
_FIRST = 256 * 1024
_CHUNK = 2 * 1024 * 1024


def ordered_chunks(track, read_range, stopped):
    """Overlap the next range with consumption, never queue a whole track."""
    url, size, _ = track
    pending = deque()
    offset = 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        while not stopped.is_set():
            while offset < size and len(pending) < 2:
                end = min(size, offset + (_CHUNK if offset else _FIRST))
                pending.append((pool.submit(read_range, url, offset, end, size, stopped), end-offset))
                offset = end
            if not pending:
                return
            future, expected = pending.popleft()
            block = future.result()
            if len(block) != expected:
                raise IOError("Incomplete input range")
            yield block


class LiveResponse(StreamingResponse):
    async def __call__(self, scope, receive, send):
        # Starlette can exit before invoking the background task on disconnect.
        try:
            await super().__call__(scope, receive, send)
        finally:
            await self.background()


def open_live(binary, tracks, read_range, name, video):
    if not _slots.acquire(blocking=False):
        raise HTTPException(503, "Streaming is busy.")
    resources = ExitStack()
    resources.callback(_slots.release)
    stopped = threading.Event()
    failed = threading.Event()
    lock = threading.Lock()
    proc = None

    def close():
        with lock:
            stopped.set()
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.wait()
            resources.close()

    def feed(track, pipe):
        try:
            with pipe:
                for block in ordered_chunks(track, read_range, stopped):
                    pipe.write(block)
        except Exception:
            # A failed range also signals its peers to stop. This must still
            # abort the MP4 instead of turning a partial input into normal EOF.
            failed.set()
            stopped.set()
            if proc.poll() is None:
                proc.kill()

    try:
        args = [binary, "-nostdin", "-loglevel", "error", "-xerror"]
        readers, writers = [], []
        # Render passes two independent descriptors. Windows only inherits the
        # standard streams, so spool the smaller soundtrack there.
        for i, track in enumerate(tracks):
            ext = track[2]
            if i and os.name == "nt":
                folder = resources.enter_context(tempfile.TemporaryDirectory())
                path = os.path.join(folder, "sound")
                with open(path, "wb") as f:
                    for block in ordered_chunks(track, read_range, stopped):
                        f.write(block)
                args += ["-protocol_whitelist", "file", "-f", ext, "-i", path]
                continue
            fd_in, fd_out = os.pipe()
            readers.append(resources.enter_context(os.fdopen(fd_in, "rb")))
            writers.append(resources.enter_context(os.fdopen(fd_out, "wb")))
            args += ["-protocol_whitelist", "pipe", "-f", ext, "-i", f"pipe:{fd_in if i else 0}"]
        if video:
            args += ["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy"]
            args += ["-c:a", "copy"] if tracks[1][2] == "mov" else ["-c:a", "aac", "-b:a", "160k"]
            args += ["-movflags", "+empty_moov+default_base_moof+frag_keyframe",
                     "-frag_duration", "1000000", "-f", "mp4"]
        else:
            args += ["-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2", "-f", "mp3"]
        inherited = tuple(reader.fileno() for reader in readers[1:])
        proc = subprocess.Popen([*args, "pipe:1"], stdin=readers[0], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, pass_fds=inherited)
        resources.callback(proc.stdout.close)
        for reader in readers:
            reader.close()
        for track, pipe in zip(tracks, writers):
            threading.Thread(target=feed, args=(track, pipe), daemon=True).start()

        def timeout():
            if proc.poll() is None:
                failed.set()
                proc.kill()

        startup = threading.Timer(15, timeout)
        startup.daemon = True
        startup.start()
        resources.callback(startup.cancel)
        first = bytearray()
        while len(first) < 1024 * 1024:
            part = proc.stdout.read1(65536)
            if not part:
                break
            first.extend(part)
            if (video and b"mdat" in first and b"moof" in first) or (not video and len(first) >= 4096):
                break
        startup.cancel()
        if failed.is_set() or proc.poll() not in (None, 0):
            raise HTTPException(502, "The source could not start streaming.")
        if video and not all(marker in first for marker in (b"ftyp", b"vide", b"soun", b"moof", b"mdat")):
            raise HTTPException(422, "Missing video or soundtrack.")
        if not video and len(first) < 128:
            raise HTTPException(422, "Missing audio.")

        def chunks():
            try:
                yield bytes(first)
                while part := proc.stdout.read(128 * 1024):
                    yield part
                if proc.wait() or failed.is_set():
                    # Abort the HTTP response instead of reporting partial media as complete.
                    raise IOError("Media stream was interrupted")
            finally:
                close()

        return LiveResponse(chunks(), media_type="video/mp4" if video else "audio/mpeg",
            headers={"Content-Disposition": f'attachment; filename="{name}"',
                     "X-Accel-Buffering": "no", "Cache-Control": "private, no-store"},
            background=BackgroundTask(close))
    except BaseException:
        close()
        raise
