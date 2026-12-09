# Production image for the Carla Création website: NestJS API serving a
# built React frontend. Multi-stage: frontend and backend build in parallel,
# only their build output + runtime deps end up in the final image.

FROM node:22-alpine AS client-build
WORKDIR /build/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
RUN npm run build

FROM node:22-alpine AS api-build
WORKDIR /build/api
COPY api/package.json api/package-lock.json ./
RUN npm ci
COPY api/ ./
RUN npm run build
# Strip devDependencies (jest, ts-jest, supertest, @nestjs/testing, type
# packages...) from node_modules now that the build is done — none of that
# test tooling belongs in the shipped image, it only widens the scanned
# surface for no runtime benefit. ts-node/typescript stay (they're runtime
# `dependencies`, needed for the migration/seed CLI scripts below).
RUN npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app

# pg_dump, for `npm run backup` (scripts/backup.ts) to work via
# `docker compose exec web npm run backup` — not needed by the app itself
# at request-serving time, only by that one manual/cron script.
RUN apk add --no-cache postgresql-client

# Alpine's OpenSSL packages lag behind the base image build — bump them
# explicitly so Trivy's OS-package scan doesn't flag whatever's newest.
#   - libssl3/libcrypto3: CVE-2026-14456, DoS via unbounded memory growth
#     in the QUIC server (fixed 3.5.8-r0).
RUN apk upgrade --no-cache libssl3 libcrypto3

# npm n'est pas livré dans l'image : il embarque ses propres copies de tar,
# brace-expansion, undici… qui accumulaient les failles signalées par Trivy
# (et autant d'exceptions) sans jamais servir au site. Le conteneur n'en a
# besoin que pour `npm run <script>` (migrations au déploiement, sauvegarde,
# seed) : api/docker/npm-run.cjs le remplace pour exactement cet usage.
# corepack part aussi : il n'est jamais utilisé ici.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY api/docker/npm-run.cjs /usr/local/bin/npm

COPY --from=api-build /build/api/node_modules ./node_modules
COPY --from=api-build /build/api/dist ./dist
COPY --from=api-build /build/api/scripts ./scripts
COPY --from=api-build /build/api/src ./src
COPY --from=api-build /build/api/tsconfig.json ./tsconfig.json
COPY --from=api-build /build/api/package.json ./package.json
COPY --from=client-build /build/client/dist /client/dist
# Bundle de rendu serveur : prérendu HTML des pages publiques (api/src/common/ssr.ts).
COPY --from=client-build /build/client/dist-ssr /client/dist-ssr

RUN chmod 755 /usr/local/bin/npm \
  && mkdir -p data uploads \
  && addgroup -S app && adduser -S app -G app \
  && chown -R app:app /app /client
USER app

ENV NODE_ENV=production
ENV TZ=Europe/Paris
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
