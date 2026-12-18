FROM node:22-alpine

WORKDIR /app
COPY schedule.mjs scheduler.mjs ./
USER node
CMD ["node", "scheduler.mjs"]
