FROM node:22-bookworm-slim

WORKDIR /app
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile && pnpm --filter @parker2808/cms-api... build

ENV NODE_ENV=production
CMD ["node", "apps/api/dist/main.js"]
