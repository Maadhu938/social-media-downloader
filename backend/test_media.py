import asyncio
import io
import json
import os
import time
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, Mock
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request

from fastapi import HTTPException
from yt_dlp.cookies import YoutubeDLCookieJar
import main


class MediaTests(unittest.TestCase):
    def options(self, *formats, platform="youtube"):
        return main.build_media({"formats": formats}, platform, "https://backend")["downloadOptions"]

    def test_youtube_context_stays_on_own_track(self):
        url = 'https://r.googlevideo.com/videoplayback?source=fixture'
        jar = main._entries_to_cookies([('sample','test','.youtube.com',True)])
        main.remember_tracks({'formats':[{'url':url, 'http_headers':{
            'User-Agent':'extractor', 'Cookie':'private', 'Authorization':'private'}}]}, jar)
        _, headers = main.youtube_request_context(url)
        self.assertEqual(headers['User-Agent'], 'extractor')
        self.assertNotIn('Cookie', headers)
        self.assertNotIn('Authorization', headers)
        _, other = main.youtube_request_context(url+'2')
        self.assertNotEqual(other['User-Agent'], 'extractor')

    def test_youtube_environment_overrides_old_file_and_is_domain_scoped(self):
        with patch.dict(os.environ, {'YOUTUBE_COOKIE':'sample=fake'}), patch.object(main.os.path, 'exists', return_value=True), patch.object(main, '_load_cookies_from_file') as old:
            cookies = main.load_cookies('youtube')
            self.assertEqual([c.domain for c in cookies], ['.youtube.com'])
            old.assert_not_called()

    def test_youtube_resolution_and_audio_choices(self):
        root = "https://v.googlevideo.com/"
        formats = [dict(url=root + str(h), height=h, vcodec="avc1", ext="mp4",
                        acodec="aac" if h == 360 else "none")
                   for h in (360, 480, 720, 1080, 1440, 2160)]
        options = self.options(*formats,
            dict(url=root+"aac", ext="m4a", vcodec="none", acodec="aac", abr=128),
            dict(url=root+"opus", ext="webm", vcodec="none", acodec="opus", abr=160))
        self.assertEqual([o["quality"] for o in options[:6]], ["2160p","1440p","1080p","720p","480p","360p"])
        for video in options[:5]:
            self.assertTrue(video["hasAudio"])
            self.assertEqual(parse_qs(urlsplit(video["url"]).query)["audio_url"], [root+"aac"])
        self.assertTrue(options[5]["instant"])
        self.assertEqual({o["format"] for o in options[6:]}, {"m4a", "webm"})

    def test_stream_checks_bytes_and_audio_mime(self):
        with patch.object(main, "build_opener") as opener:
            upstream = opener.return_value.open.return_value
            upstream.status = 200
            upstream.headers = {"Content-Type": "audio/webm", "Content-Length": "4"}
            upstream.read.return_value = b"x"
            url = "https://v.googlevideo.com/play?clen=4"
            self.assertEqual(main.check_stream(url, "audio.webm").media_type, "audio/webm")
            upstream.read.return_value = b""
            with self.assertRaises(HTTPException):
                main.check_stream(url, "audio.webm")
            with self.assertRaises(HTTPException):
                main.check_stream(url, "video.mp4")

    def test_ready_file_is_single_use(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "file.mp4")
            path.write_bytes(b"media")
            response = main.FileResponse(path, filename="file.mp4")
            result = main.delivery(response, True)
            self.assertEqual(result["bytes"], 5)
            self.assertIs(main.ready(result["ticket"]), response)
            with self.assertRaises(HTTPException):
                main.ready(result["ticket"])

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


    def test_complete_youtube_ranges_resume_an_interrupted_response(self):
        url = 'https://r.googlevideo.com/videoplayback?clen=8&mime=video%2Fmp4&sig=secret'
        def part(start, data):
            response = io.BytesIO(data)
            response.status = 206
            response.headers = {'Content-Range': f'bytes {start}-7/8'}
            response.geturl = lambda: url
            return response
        opener = Mock()
        opener.open.side_effect = [part(0, b'abc'), part(3, b'defgh')]
        with tempfile.TemporaryDirectory() as tmp, patch.object(main, 'build_opener', return_value=opener):
            args = main.stage_youtube_inputs(main.ffmpeg_input(url), tmp)
            self.assertEqual(Path(args[-1]).read_bytes(), b'abcdefgh')
            self.assertEqual([c.args[0].get_header('Range') for c in opener.open.call_args_list],
                             ['bytes=0-7', 'bytes=3-7'])
            self.assertNotIn(url, args)

    def test_partial_or_wrong_ranges_are_not_downloads(self):
        opener = Mock()
        response = io.BytesIO(b'123')
        response.status = 206
        response.headers = {'Content-Range': 'bytes 1-3/4'}
        opener.open.return_value = response
        with tempfile.TemporaryDirectory() as tmp, patch.object(main, 'build_opener', return_value=opener):
            with self.assertRaises(HTTPException) as caught:
                main.stage_track('https://cdn.googlevideo.com/clip', Path(tmp)/'part', 4, time.monotonic()+5)
        self.assertEqual(caught.exception.status_code, 502)

    def test_ffmpeg_diagnostics_omit_signed_urls(self):
        error = subprocess.CalledProcessError(1, ['ffmpeg'], stderr=b'https://cdn.googlevideo.com/v?sig=secret: HTTP error 403 Forbidden')
        with self.assertLogs('uvicorn.error', level='WARNING') as captured:
            result = main.ffmpeg_failure(error)
        self.assertNotIn('secret', str(captured.output))
        self.assertIn('403', str(captured.output))
        self.assertEqual(result.status_code, 502)

    def test_cookie_file_generation_always_satisfies_netscape_dot_rule(self):
        fake_val = 'fake_session_12345'
        samples = [
            (fake_val, main.INSTAGRAM_DOMAINS),
            (f'sessionid={fake_val}; ds_user_id=42; Path=/; Secure', main.INSTAGRAM_DOMAINS),
            (f'instagram.com\tTRUE\t/\tTRUE\t1829411986\tsessionid\t{fake_val}', main.INSTAGRAM_DOMAINS),
            (f'#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t1829411986\tsessionid\t{fake_val}', main.INSTAGRAM_DOMAINS),
            (f'instagram.com\\tTRUE\\t/\\tTRUE\\t1829411986\\tsessionid\\t{fake_val}', main.INSTAGRAM_DOMAINS),
            (json.dumps([
                {'name': 'sessionid', 'value': fake_val, 'domain': 'instagram.com', 'hostOnly': False, 'secure': True},
                {'name': 'csrftoken', 'value': 'csrf_fake', 'domain': 'www.instagram.com', 'hostOnly': True, 'secure': True},
            ]), main.INSTAGRAM_DOMAINS),
        ]
        with tempfile.TemporaryDirectory() as tmp, patch.object(main.tempfile, 'gettempdir', return_value=tmp):
            for idx, (raw, domains) in enumerate(samples):
                entries = main._parse_env_cookies(raw, domains)
                self.assertTrue(entries, f'sample {idx} produced no entries')
                path = main._write_cookie_file(entries, f'test_{idx}.txt')
                jar = YoutubeDLCookieJar(path)
                jar.load(ignore_discard=True, ignore_expires=True)
                req = Request('https://www.instagram.com/reel/abc/')
                jar.add_cookie_header(req)
                self.assertIn(fake_val, req.get_header('Cookie') or '')

    def test_youtube_cookies_file_and_instagram_session_stay_separated(self):
        fake_ig = 'ig_fake_session_token_999'
        fake_yt = 'yt_fake_cookie_token_888'
        with tempfile.TemporaryDirectory() as tmp:
            cwd = os.getcwd()
            os.chdir(tmp)
            try:
                Path(tmp, 'cookies.txt').write_text(
                    '# Netscape HTTP Cookie File\n'
                    f'.youtube.com\tTRUE\t/\tTRUE\t4102444800\tLOGIN_INFO\t{fake_yt}\n',
                    encoding='utf-8',
                )
                with patch.dict(os.environ, {'INSTAGRAM_SESSIONID': fake_ig, 'YOUTUBE_COOKIE': ''}, clear=False):
                    ig_cookies = main.load_cookies('instagram')
                    yt_cookies = main.load_cookies('youtube')
                    self.assertTrue(ig_cookies)
                    self.assertTrue(all('instagram.com' in c.domain for c in ig_cookies))
                    self.assertFalse(any(c.value == fake_yt for c in ig_cookies))
                    self.assertTrue(any(c.value == fake_ig for c in ig_cookies))

                    self.assertTrue(yt_cookies)
                    self.assertTrue(all('youtube.com' in c.domain for c in yt_cookies))
                    self.assertFalse(any(c.value == fake_ig for c in yt_cookies))
                    self.assertTrue(any(c.value == fake_yt for c in yt_cookies))

                    health = main.health_check()
                    self.assertTrue(health['has_cookies'])
                    self.assertTrue(health['has_instagram_cookies'])
                    self.assertTrue(health['has_youtube_cookies'])
                    self.assertNotIn(fake_ig, json.dumps(health))
                    self.assertNotIn(fake_yt, json.dumps(health))
            finally:
                os.chdir(cwd)

    def test_extract_sync_loads_cookies_in_memory_and_never_leaks_cookie_secrets(self):
        fake_secret = '34807193816%3AFAKE_SECRET_NEVER_LEAK%3A19'
        raw_err = (
            "ERROR: invalid Netscape format cookies file '/tmp/cookies.txt': "
            f"'instagram.com\\tTRUE\\t/\\tTRUE\\t1829411986\\tsessionid\\t{fake_secret}'"
        )
        captured_opts = {}

        class FakeYDL:
            def __init__(self, opts):
                captured_opts.update(opts)
                self.cookiejar = YoutubeDLCookieJar()

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def add_info_extractor(self, _ext):
                pass

            def extract_info(self, *_args, **_kwargs):
                raise main.yt_dlp.utils.DownloadError(raw_err)

        with patch.dict(os.environ, {'INSTAGRAM_SESSIONID': fake_secret}, clear=False), \
                patch.object(main.yt_dlp, 'YoutubeDL', FakeYDL), \
                self.assertLogs('uvicorn.error', level='WARNING') as captured_logs:
            with self.assertRaises(HTTPException) as caught:
                main.extract_sync('https://www.instagram.com/reel/abc123/', 'https://backend')

        self.assertNotIn('cookiefile', captured_opts)
        self.assertEqual(caught.exception.status_code, 502)
        self.assertNotIn(fake_secret, caught.exception.detail)
        self.assertNotIn('sessionid', caught.exception.detail.lower())
        self.assertNotIn('/tmp/cookies.txt', caught.exception.detail)
        self.assertNotIn(fake_secret, str(captured_logs.output))
        self.assertNotIn('cookies.txt', str(captured_logs.output))

    def test_parallel_chunk_staging_reassembles_exact_bytes_and_aborts_on_403(self):
        payload = b'ABCDEFGHIJKL'
        url = 'https://r.googlevideo.com/videoplayback?clen=12&mime=video%2Fmp4'

        def make_opener():
            opener = Mock()
            def fake_open(req, timeout=20):
                range_hdr = req.get_header('Range')
                start_s, end_s = range_hdr.replace('bytes=', '').split('-')
                start, end = int(start_s), int(end_s)
                resp = io.BytesIO(payload[start:end + 1])
                resp.status = 206
                resp.headers = {'Content-Range': f'bytes {start}-{end}/{len(payload)}'}
                resp.geturl = lambda: url
                return resp
            opener.open.side_effect = fake_open
            return opener

        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(main, 'STAGE_CHUNK_SIZE', 4), \
                patch.object(main, 'build_opener', side_effect=lambda *_: make_opener()):
            dest = Path(tmp) / 'merged.mp4'
            main.stage_track(url, dest, len(payload), time.monotonic() + 5)
            self.assertEqual(dest.read_bytes(), payload)

        def fail_opener():
            opener = Mock()
            opener.open.side_effect = main.HTTPError(url, 403, 'Forbidden', {}, None)
            return opener

        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(main, 'STAGE_CHUNK_SIZE', 4), \
                patch.object(main, 'build_opener', side_effect=lambda *_: fail_opener()):
            with self.assertRaises(HTTPException) as caught:
                main.stage_track(url, Path(tmp) / 'fail.mp4', len(payload), time.monotonic() + 5)
        self.assertEqual(caught.exception.status_code, 502)

    def test_extract_cache_hits_and_skips_stories_and_expiring_links(self):
        main._EXTRACT_CACHE.clear()
        calls = 0

        class FakeYDL:
            def __init__(self, _opts):
                self.cookiejar = YoutubeDLCookieJar()

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def add_info_extractor(self, _ext):
                pass

            def extract_info(self, target_url, **_kwargs):
                nonlocal calls
                calls += 1
                exp = int(time.time()) + (30 if 'soon' in target_url else 3600)
                return {
                    'id': 'clip1',
                    'title': 'Demo',
                    'formats': [{'url': f'https://cdn.cdninstagram.com/v.mp4?expire={exp}', 'ext': 'mp4', 'height': 720}],
                }

        with patch.object(main.yt_dlp, 'YoutubeDL', FakeYDL):
            url = 'https://www.instagram.com/reel/cachetest/'
            r1 = main.extract_sync(url, 'https://backend')
            r2 = main.extract_sync(url, 'https://backend')
            self.assertEqual(r1, r2)
            self.assertEqual(calls, 1)

            story_url = 'https://www.instagram.com/stories/user/123456789/'
            main.extract_sync(story_url, 'https://backend')
            main.extract_sync(story_url, 'https://backend')
            self.assertEqual(calls, 3)

            soon_url = 'https://www.instagram.com/reel/soon/'
            main.extract_sync(soon_url, 'https://backend')
            main.extract_sync(soon_url, 'https://backend')
            self.assertEqual(calls, 5)

    def test_direct_audio_beats_hls_manifest_even_with_missing_language_preference(self):
        options = self.options(
            dict(url='https://manifest.googlevideo.com/a.m3u8', ext='mp4', protocol='m3u8_native', vcodec='none', language_preference=None),
            dict(url='https://r.googlevideo.com/audio?itag=140', ext='m4a', protocol='https', vcodec='none', acodec='mp4a.40.2', language_preference=-1, abr=130),
            dict(url='https://r.googlevideo.com/v', height=720, acodec='none', vcodec='avc1'),
        )
        audio = next(o for o in options if o['type'] == 'audio')
        self.assertEqual(audio['format'], 'm4a')
        self.assertEqual(urlsplit(audio['url']).path, '/stream')

    def test_instagram_url_normalization_and_story_api_fallback(self):
        self.assertEqual(
            main._normalize_instagram_url('https://m.instagram.com/stories/creator/1234567890_999/'),
            'https://www.instagram.com/stories/creator/1234567890/',
        )

        # Reject off-domain redirects from /share/
        opener = Mock()
        opener.open.side_effect = main.HTTPError(
            'https://www.instagram.com/share/p/abc/', 302, 'Found', {'Location': 'https://evil.example/p/bad/'}, io.BytesIO()
        )
        with patch.object(main, 'build_opener', return_value=opener):
            self.assertEqual(
                main._normalize_instagram_url('https://www.instagram.com/share/p/abc/'),
                'https://www.instagram.com/share/p/abc/',
            )

        # _extract_instagram_story_via_api handles video/photo and rejects private/expired/wrong-user
        future = int(time.time()) + 3600
        cookie = main._build_cookie_object('csrftoken', 'csrf_fake', '.instagram.com', True, future)
        def make_api_resp(item):
            resp = io.BytesIO(json.dumps({'items': [item]}).encode('utf-8'))
            resp.status = 200
            resp.__enter__ = lambda s: s
            resp.__exit__ = lambda *a: None
            return resp

        api_opener = Mock()
        api_opener.open.return_value = make_api_resp({
            'pk': '1234567890',
            'media_type': 1,
            'expiring_at': future,
            'user': {'username': 'creator', 'is_private': False},
            'image_versions2': {'candidates': [{'url': 'https://scontent.cdninstagram.com/story.jpg'}]},
        })
        with patch.object(main, 'build_opener', return_value=api_opener):
            info = main._extract_instagram_story_via_api('1234567890', 'creator', [cookie])
            self.assertEqual(info['photo']['url'], 'https://scontent.cdninstagram.com/story.jpg')
            self.assertEqual(api_opener.open.call_args.args[0].get_header('X-csrftoken'), 'csrf_fake')

        class FailingStoryYDL:
            def __init__(self, _opts):
                self.cookiejar = YoutubeDLCookieJar()
            def __enter__(self):
                return self
            def __exit__(self, *args):
                pass
            def add_info_extractor(self, _ext):
                pass
            def extract_info(self, *_args, **_kwargs):
                raise main.yt_dlp.utils.DownloadError('This content is unreachable')

        fallback_info = {
            'id': '1234567890',
            'description': 'Story photo',
            'uploader': 'creator',
            'photo': {'url': 'https://scontent.cdninstagram.com/story.jpg', 'width': 1080, 'height': 1920},
            'formats': [{'url': 'https://scontent.cdninstagram.com/story.jpg', 'ext': 'jpg', 'format_id': 'photo'}],
        }
        with patch.object(main.yt_dlp, 'YoutubeDL', FailingStoryYDL), \
                patch.object(main, '_extract_instagram_story_via_api', return_value=fallback_info):
            res = main.extract_sync('https://www.instagram.com/stories/creator/1234567890_99/', 'https://backend')
            self.assertTrue(res['success'])
            self.assertEqual(res['data']['downloadOptions'][0]['type'], 'image')

    def test_instagram_photos_handles_missing_width_in_candidates(self):
        sample = {
            'pk': '1234567',
            'media_type': 1,
            'image_versions2': {'candidates': [{'url': 'https://scontent.cdninstagram.com/still.jpg'}]},
        }
        with main.yt_dlp.YoutubeDL({'quiet': True}) as ydl:
            raw = main.InstagramPostPhotosIE(ydl)._extract_product(sample, get_comments=False)
            self.assertEqual(raw['photo']['url'], 'https://scontent.cdninstagram.com/still.jpg')
