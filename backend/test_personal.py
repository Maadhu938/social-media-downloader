from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend import personal


class PersonalTests(unittest.TestCase):
    def test_scoped_session(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "sample.txt"
            path.write_text("# Netscape HTTP Cookie File\n"
                            ".instagram.com\tTRUE\t/\tTRUE\t4102444800\tname\ttest\n"
                            ".instagram.com\tTRUE\t/\tTRUE\t1\told\ttest\n"
                            ".facebook.com\tTRUE\t/\tTRUE\t4102444800\tother\ttest\n")
            self.assertEqual([c.name for c in personal.load_session(path, "instagram")], ["name"])
            with self.assertRaises(ValueError):
                personal.load_session(path, "twitter")

    def test_only_supported_sites(self):
        for site, domains in personal.SITES.items():
            for domain in domains:
                self.assertEqual(personal.site_for("https://www." + domain + "/post/123"), site)
        for url in ["https://x.com.example/post", "http://instagram.com/post",
                    "https://user@facebook.com/post", "https://127.0.0.1/video"]:
            with self.assertRaises(ValueError):
                personal.site_for(url)

    def test_personal_download_uses_only_local_extractor(self):
        for mode in ["a", "v"]:
            with patch.object(personal.getpass, "getpass", return_value="https://x.com/name/status/1"), \
                    patch("builtins.input", side_effect=["unused", mode]), \
                    patch.object(personal, "load_session", return_value=["stub"]), \
                    patch.object(personal.shutil, "which", return_value="ffmpeg"), \
                    patch.object(personal.yt_dlp, "YoutubeDL") as factory:
                personal.main()
                client = factory.return_value.__enter__.return_value
                client.cookiejar.set_cookie.assert_called_once_with("stub")
                client.extract_info.assert_called_once_with("https://x.com/name/status/1", download=True)
                self.assertEqual("postprocessors" in factory.call_args.args[0], mode == "a")
