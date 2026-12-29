# syntax=docker/dockerfile:1
FROM node:22-alpine AS web
WORKDIR /src
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web .
COPY sim /sim
RUN npm run build

FROM node:22-alpine AS admin
WORKDIR /src
COPY admin/package.json admin/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY admin .
RUN npm run build

# Runs as a plain user, not as root.
FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/headers.conf /etc/nginx/headers.conf
COPY --from=web /src/dist /usr/share/nginx/html
COPY --from=admin /src/dist/admin/browser /usr/share/nginx/html/admin
