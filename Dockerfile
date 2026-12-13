FROM node:22-slim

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
