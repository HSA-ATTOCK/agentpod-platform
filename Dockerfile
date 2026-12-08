# Production image for Baba (Next.js standalone server).
#   docker build -t baba .
#   docker run --env-file .env.production -p 3000:3000 baba
# NEXT_PUBLIC_* values are built into the browser code, so pass them at build time:
#   docker build --build-arg NEXT_PUBLIC_SUPABASE_URL=... --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=... \
#                --build-arg NEXT_PUBLIC_SITE_URL=https://app.example.com -t baba .

FROM public.ecr.aws/docker/library/node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM public.ecr.aws/docker/library/node:22-alpine AS build
WORKDIR /app
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY \
    NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_OUTPUT=standalone \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# public/ may be empty, and git doesn't keep empty folders
RUN mkdir -p public && npm run build

FROM public.ecr.aws/docker/library/node:22-alpine AS run
WORKDIR /app
# Which commit this is (shown in error report emails), and where it came from: Admin → System health
# compares it with the branch on GitHub to show the updates that aren't live yet
ARG BABA_VERSION=unknown
ARG BABA_BRANCH=
ARG BABA_REPO=
ARG BABA_BUILT_AT=
ENV BABA_VERSION=$BABA_VERSION \
    BABA_BRANCH=$BABA_BRANCH \
    BABA_REPO=$BABA_REPO \
    BABA_BUILT_AT=$BABA_BUILT_AT
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# Runs as a non-root user with only the built files
RUN addgroup -S baba && adduser -S baba -G baba
# A headless browser for reading websites that build their pages with JavaScript (website import)
RUN apk add --no-cache chromium nss freetype harfbuzz ttf-freefont ca-certificates
COPY --from=build --chown=baba:baba /app/.next/standalone ./
COPY --from=build --chown=baba:baba /app/.next/static ./.next/static
COPY --from=build --chown=baba:baba /app/public ./public
USER baba
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "server.js"]
