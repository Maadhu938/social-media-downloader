# ClipHarbor

ClipHarbor downloads media from Instagram, YouTube, Facebook, TikTok, Pinterest and X. The frontend and Node API run on Vercel. A separate Python service handles yt-dlp and FFmpeg.

## Features

- YouTube video downloads require both video and audio in one MP4. FFmpeg combines separate tracks when needed. Audio Only is a separate choice.
- Instagram supports Reels, public posts at /p/POST_CODE/, mixed photo and video carousels, and individual Story links at /stories/USERNAME/NUMERIC_ID/. Use the carousel arrows to select an item.
- Stories must still be available. Instagram can require sign-in. If necessary, configure an authorized session through INSTAGRAM_SESSIONID on the backend. Keep credentials out of the frontend and source control.
- Paste a link for automatic detection, preview available media and revisit recent downloads saved on this device.
- The interface uses self-hosted Figtree, Newsreader and Framework7 Icons. License files live in assets/. Light and neutral dark themes respect reduced motion.
- Keep the guides index and each article in a single column. Include a relevant illustration with new articles and add their URLs to sitemap.xml.

---

## 📁 Project Architecture

```
instasave/
├── index.html          # Semantic HTML5 frontend with SEO meta tags
├── style.css           # Typography, light and dark themes, responsive layouts
├── app.js              # Client-side controller (auto-detect, clipboard API, video preview, history)
├── backend/            # FastAPI, yt-dlp and FFmpeg media service
├── sitemap.xml         # XML Sitemap for search engines
├── robots.txt          # SEO crawler rules
├── vercel.json         # Vercel deployment & serverless function configuration
├── server.js           # Local development server (zero npm dependencies required)
├── package.json        # Project metadata
└── api/
    ├── download.js     # Master unified API dispatcher with auto-detection
    ├── instagram.js    # Instagram Reels & media scraper
    ├── facebook.js     # Facebook Reels & Watch video scraper
    ├── pinterest.js    # Pinterest video & pin scraper
    ├── youtube.js      # YouTube Shorts, video & audio extractor
    └── proxy.js        # Media streaming proxy with Content-Disposition attachment headers
```

---

## 🚀 How to Run Locally

The browser uses the Node API on port 3000. For full extraction and audio conversion, run the Python backend too. Use Python 3.11+, Node 24 and FFmpeg on PATH, or build the Docker image in `backend/`.

In the first terminal, install yt-dlp with its default dependencies and start the extractor.

~~~sh
python -m pip install -U -r backend/requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
~~~

In a second PowerShell terminal, point Node at the local extractor and open http://127.0.0.1:3000.

~~~powershell
$env:YTDLP_BACKEND_URL = "http://127.0.0.1:8000"
npm start
~~~

For deployment, rebuild both Python services before publishing the frontend. Set `YTDLP_BACKEND_URL` and optionally `YTDLP_BACKEND_URL_2` to their public HTTPS origins in the Vercel environment. Check `/health` on each for FFmpeg and the JavaScript runtime. The API remembers the last working service. If a download fails, the browser can retry `/audio` or `/mux` on the other service.

Auto and the platform tabs use the same provider order. Instagram starts with its mobile API. All platforms then try RapidAPI before Render. A native extractor runs last where available. Set `RAPIDAPI_KEY` on the server to enable RapidAPI. Keep the key out of browser code and source control.

If audio extraction fails on a supported social video, the browser can read its audio track locally. This runs locally using the browser bundle from [MediaBunny 1.66.8](https://www.npmjs.com/package/mediabunny/v/1.66.8) under MPL 2.0. To refresh the vendored file, copy `node_modules/mediabunny/dist/bundles/mediabunny.min.mjs` to `assets/mediabunny-1.66.8.js` and include its license.

Audio Only uses a separate audio stream when available. For combined streams on supported media hosts, FFmpeg extracts an MP3. Silent videos and images have no audio option. Some sources omit track metadata, in which case the audio request may report that no track was found.

Run the offline checks with Node 24 and the Python dependencies above.

~~~sh
node --test
python -m unittest discover -s backend -p "test_*.py"
~~~

---

## YouTube online downloads

Online Save requests use [WebDownloader](https://save.brianrianrehan.com/docs) to prepare MP4 or MP3 files. If audio job creation fails, ClipHarbor requests a full MP3 from [Samplecut](https://samplecut.app/guides/free-audio-api). These providers can impose limits or be unavailable. The browser receives temporary download links and hands file transfers to the device.

To verify requests to `/api/youtube-job`, create a Managed Cloudflare Turnstile widget for the site hostname. Set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in Vercel Production and redeploy. With neither variable set, verification is disabled. Setting only one disables job creation. The secret stays on the server. Verification applies to online job creation, not local processing or extraction.

## Personal downloads

Use `ClipHarbor-Personal.cmd` on Windows or `python -m backend.personal` in a local terminal. Install the backend requirements and FFmpeg first. This separate tool accepts individual video links from Instagram, Facebook, Pinterest, TikTok, X and YouTube. It can only request media that the account already has permission to view and save. Availability depends on the source and yt-dlp support. It handles the first playlist item only.

Enter the post URL, the path to your own site-specific Netscape cookie file, and V for video with sound or A for MP3. The tool reads matching unexpired cookies in memory and saves to `~/Downloads/ClipHarbor`. Keep cookie files outside this repository and private to your account. Never paste them into chat, public hosting settings or the site. The personal tool does not send links or credentials to ClipHarbor servers or public extraction APIs.

## Desktop downloads

If a YouTube track plays in the browser but the cloud processors cannot read it, you can use FFmpeg on the same computer as your browser. This requires Python 3.11+ and the backend dependencies. From a local checkout of this repository, run `python -m pip install -r backend/requirements.txt` once. FFmpeg can be on PATH or provided by imageio-ffmpeg.

1. Double-click `ClipHarbor.cmd` on Windows or run `python -m backend.desktop` in the project directory. Keep that terminal open.
2. Open [ClipHarbor](https://clipharbor.maadhuapps.tech/#desktop) in Chrome on that computer and extract your YouTube link.
3. Under **Save with desktop FFmpeg**, check **Use this computer for YouTube downloads**. Click **Save** for a video or an Audio Only track. Allow local network access if Chrome asks.
4. Press Ctrl+C in the terminal when finished.

The helper listens only on 127.0.0.1 port 18798. It accepts direct YouTube track URLs from the production site, processes temporary files locally and returns the output to the browser. It does not handle playlists. The checkbox resets on reload.

## ☁️ How to Deploy to Vercel

Deploy the Python service separately and configure YTDLP_BACKEND_URL before publishing the frontend.

### Method 1: Deploy via GitHub (Recommended)
1. Push your repository to GitHub:
   ```bash
   git init
   git add .
   git commit -m "Initial commit of ClipHarbor"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/clipharbor.git
   git push -u origin main
   ```
2. Go to [vercel.com](https://vercel.com) and log in.
3. Click **"Add New..."** -> **"Project"**.
4. Select your `clipharbor` repository.
5. Leave all build settings as default (Framework Preset: **Other**) and click **"Deploy"**.
6. Your site is live on your custom `*.vercel.app` domain!

### Method 2: Deploy via Vercel CLI
```bash
npm i -g vercel
vercel
```

---

## Site identity

The display name is ClipHarbor. The canonical site and backend URLs still use the existing deployment hosts. Update the canonical URLs, sitemap, robots file and redirects together if the domain changes. Support, privacy and copyright inquiries use clipharbor.support@gmail.com. The contact page opens a draft in the visitor’s mail app.
