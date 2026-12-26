import asyncio
import json
import shutil
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

import main
import live


class LiveTests(unittest.TestCase):
    def test_ordered_ranges_are_bounded_and_checked(self):
        stop = threading.Event()
        def read(url, start, end, size, stopped):
            return bytes([start]) * (end - start)
        with patch.object(live, "_FIRST", 3), patch.object(live, "_CHUNK", 4):
            result = list(live.ordered_chunks(("url", 10, "mov"), read, stop))
            self.assertEqual(result, [bytes(3), bytes([3])*4, bytes([7])*3])
        with self.assertRaises(IOError):
            list(live.ordered_chunks(("url", 100, "mov"), lambda *_: b"", stop))

    def test_requires_finite_tracks_and_correct_media_type(self):
        for url in ("https://example.org/videoplayback?clen=3&mime=audio/mp4",
                    "https://r.googlevideo.com/videoplayback?clen=3&mime=video/mp4",
                    "https://r.googlevideo.com/videoplayback?mime=audio/webm"):
            with self.assertRaises(HTTPException):
                main.start_live(url)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
    def test_mux_all_heights_and_mp3(self):
        def ff(*args):
            subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", *args], check=True)

        async def receive(response):
            try:
                return b"".join([part async for part in response.body_iterator])
            finally:
                await response.background()

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            sound = root / "source.m4a"
            picture = root / "source.mp4"
            ff("-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:a", "aac",
               "-movflags", "+faststart", str(sound))
            url = "https://r.googlevideo.com/videoplayback?mime={}/mp4&clen={}"
            audio = url.format("audio", sound.stat().st_size)
            def read(track, start, end, size, stop):
                return (sound if track == audio else picture).read_bytes()[start:end]

            with patch.object(main, "live_range", side_effect=read):
                for height in (144, 240, 360, 480, 720, 1080, 1440, 2160, None):
                    with self.subTest(height=height):
                        if height:
                            width = round(height * 8 / 9) * 2
                            ff("-f", "lavfi", "-i", f"color=blue:size={width}x{height}:rate=3",
                               "-t", "2", "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast",
                               "-movflags", "+faststart", str(picture))
                            result = main.start_live(url.format("video", picture.stat().st_size), audio)
                        else:
                            result = main.start_live(audio)
                        self.assertTrue(result["streaming"])
                        response = main.ready(result["ticket"])
                        self.assertNotIn("content-length", response.headers)
                        output = root / ("result.mp4" if height else "result.mp3")
                        output.write_bytes(asyncio.run(receive(response)))
                        meta = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                            "format=duration:stream=codec_type,height,codec_name", "-of", "json", str(output)]))
                        self.assertAlmostEqual(float(meta["format"]["duration"]), 2, delta=0.15)
                        self.assertEqual([s["codec_type"] for s in meta["streams"]],
                                         ["video","audio"] if height else ["audio"])
                        if height:
                            self.assertEqual(meta["streams"][0]["height"], height)
                            self.assertEqual(meta["streams"][1]["codec_name"], "aac")
                        else:
                            self.assertEqual(meta["streams"][0]["codec_name"], "mp3")
                with patch.object(main, "live_range", return_value=b""):
                    with self.assertRaises((HTTPException, IOError)):
                        main.start_live(audio)
