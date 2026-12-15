# Public Slopstop site + playground API (SLOPSTOP_MODE=public). Stores no user input.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/
COPY packages/cli/package.json packages/cli/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY packages packages
COPY apps apps
COPY bench/results bench/results
RUN npm run build

FROM node:24-slim
ENV NODE_ENV=production SLOPSTOP_MODE=public PORT=8080 SLOPSTOP_HOME=/tmp/slopstop
WORKDIR /app
COPY --from=build /app/packages/cli/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/slopstop.mjs", "serve", "--public"]
