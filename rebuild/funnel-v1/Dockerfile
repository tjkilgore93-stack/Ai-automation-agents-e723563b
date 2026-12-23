FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=8787
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && npm cache clean --force

COPY src ./src
COPY public ./public
COPY migrations ./migrations
COPY scripts ./scripts

USER node
EXPOSE 8787
CMD ["npm", "start"]
