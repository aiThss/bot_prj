FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg python3 \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && yt-dlp --version \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY src ./src
COPY server.mjs ./server.mjs

RUN mkdir -p /data
ENV NODE_ENV=production
ENV PORT=3000
ENV KV_DB_PATH=/data/bot-prj-kv.sqlite

EXPOSE 3000
CMD ["node", "server.mjs"]
