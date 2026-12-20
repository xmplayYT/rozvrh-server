FROM node:22-alpine

WORKDIR /app
COPY schedule.mjs scheduler.mjs schedule-window.mjs archive-server.mjs archive-backup.mjs archive-sync.mjs archive-assets.json ./
RUN mkdir /data && chown node:node /data
USER node
CMD ["node", "archive-server.mjs"]
