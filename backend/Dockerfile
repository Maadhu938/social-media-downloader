FROM node:24-bookworm-slim AS javascript
FROM python:3.11-slim-bookworm

COPY --from=javascript /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

# Install ffmpeg for media processing
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN node --version && python -c "import yt_dlp_ejs"

COPY . .

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
