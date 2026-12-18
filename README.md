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

For deployment, rebuild the Python service first. Set YTDLP_BACKEND_URL to its public HTTPS origin in the frontend deployment. Without this variable the API uses the configured Render service. The browser contacts the Python service directly for /audio and /mux. Check /health for the installed version, FFmpeg and JavaScript runtime.

Audio Only uses a separate audio stream when available. For combined streams on supported media hosts, FFmpeg extracts an MP3. Silent videos and images have no audio option. Some sources omit track metadata, in which case the audio request may report that no track was found.

Run the offline checks with Node 24 and the Python dependencies above.

~~~sh
node --test
python -m unittest discover -s backend -p "test_*.py"
~~~

---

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
