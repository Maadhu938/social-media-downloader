import asyncio
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi import HTTPException
import main


class MediaTests(unittest.TestCase):
    def options(self, *formats, platform="youtube"):
        return main.build_media({"formats": formats}, platform, "https://backend")["downloadOptions"]

    def test_platform_uses_host(self):
        self.assertEqual(main.detect_platform("https://m.youtube.com/watch?v=abc&ref=instagram.com"), "youtube")
        self.assertEqual(main.detect_platform("https://notyoutube.com/watch?v=abc"), "video")

    def test_separate_tracks_and_mux(self):
        url = "https://example.googlevideo.com/audio?sig=a%2Fb%3D&x=1"
        options = self.options(
            dict(url=url, acodec="opus", vcodec="none", ext="webm", abr=160),
            dict(url="https://example.googlevideo.com/v", height=1080, acodec="none", vcodec="avc1"),
        )
        self.assertEqual([o["type"] for o in options], ["video", "audio"])
        self.assertEqual(parse_qs(urlsplit(options[0]["url"]).query)["audio_url"], [url])
        self.assertEqual(options[1]["format"], "webm")
        self.assertEqual(options[1]["quality"], "160 kbps")
        self.assertEqual(parse_qs(urlsplit(options[1]["url"]).query)["url"], [url])

    def test_instagram_audio_is_not_a_video(self):
        [audio] = self.options(dict(url="https://cdninstagram.com/a", ext="m4a", vcodec="none"),
                               platform="instagram")
        self.assertEqual(audio["type"], "audio")
        self.assertEqual(audio["label"], "Audio Only")

    def test_silent_video(self):
        [video] = self.options(dict(url="https://video.twimg.com/s", acodec="none"), platform="twitter")
        self.assertFalse(video["hasAudio"])

    def test_combined_and_hls(self):
        for protocol in ("https", "m3u8_native"):
            url = "https://video.fbcdn.net/clip"
            video, audio = self.options(dict(url=url, protocol=protocol, height=720), platform="facebook")
            self.assertEqual(video["url"].startswith("https://backend/mux?"), protocol == "m3u8_native")
            self.assertEqual(urlsplit(audio["url"]).path, "/audio")
            self.assertEqual(audio["format"], "mp3")
            self.assertNotEqual(audio["url"], url)

    def test_no_media_or_disallowed_input(self):
        with self.assertRaises(HTTPException):
            self.options(dict(url="https://example.com/story", ext="mhtml"))
        for url in ("file:///example.mp4", "https://other.example/", "https://cdninstagram.com.other.example/"):
            with self.assertRaises(HTTPException):
                main.audio_only(url)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required")
    def test_ffmpeg_output_has_audio_only_and_cleans_up(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "sample.mp4"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=64x64",
                            "-f", "lavfi", "-i", "sine", "-t", "0.4", "-c:v", "mpeg4", "-c:a", "aac",
                            str(source)], check=True)
            with patch.object(main, "ffmpeg_input", return_value=["-i", str(source)]):
                for ext, codec in (("mp3", "mp3"), ("m4a", "aac")):
                    response = main.audio_only("sample", format=ext)
                    try:
                        streams = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                                                           "stream=codec_name,codec_type", "-of", "csv=p=0",
                                                           response.path], text=True)
                        self.assertEqual(streams.strip(), codec + ",audio")
                    finally:
                        asyncio.run(response.background())
                    self.assertFalse(Path(response.path).exists())

    def test_youtube_without_audio_cannot_return_a_silent_download(self):
        with self.assertRaises(HTTPException):
            self.options(dict(url="https://v.googlevideo.com/watch", acodec="none", height=1080))
        options = self.options(dict(url="https://v.googlevideo.com/watch", acodec="aac", height=720))
        self.assertIn("require_audio=1", options[0]["url"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required")
    def test_youtube_requires_two_tracks_even_when_source_metadata_is_wrong(self):
        with tempfile.TemporaryDirectory() as folder:
            video = str(Path(folder) / "silent.mp4")
            audio = str(Path(folder) / "audio.m4a")
            for source, target in (("color=size=64x64", video), ("sine", audio)):
                subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", source,
                                "-t", "0.5", target], check=True)
            with patch.object(main, "ffmpeg_input", side_effect=lambda path: ["-i", path]):
                with self.assertRaises(HTTPException):
                    main.mux_streams(video, require_audio=True)
                response = main.mux_streams(video, audio, require_audio=True)
                try:
                    streams = subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                                                       "stream=codec_type", "-of", "csv=p=0", response.path],
                                                      text=True)
                    self.assertEqual(streams.splitlines(), ["video", "audio"])
                finally:
                    asyncio.run(response.background())

    def test_photo_survives_post_and_story_extraction(self):
        url = "https://photo.cdninstagram.com/large.webp"
        sample = {"pk": "1234567", "media_type": 1, "image_versions2": {"candidates": [
            {"url": url, "width": 1080, "height": 1200},
            {"url": "https://photo.cdninstagram.com/small.jpg", "width": 240, "height": 300}
        ]}}
        with main.yt_dlp.YoutubeDL({"quiet": True}) as ydl:
            for extractor in (main.InstagramPostPhotosIE, main.InstagramStoryPhotosIE):
                raw = extractor(ydl)._extract_product(sample, get_comments=False)
                raw.update({"extractor": "instagram", "extractor_key": extractor.ie_key(), "title": "Test photo"})
                info = ydl.process_ie_result(raw, download=False)
                photo = main.build_media(info, "instagram", "https://backend")
                [opt] = photo["downloadOptions"]
                self.assertEqual((opt["type"], opt["url"], opt["format"]), ("image", url, "webp"))
                self.assertIsNone(photo["videoUrl"])
