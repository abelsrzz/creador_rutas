FROM node:24-bookworm-slim AS web
WORKDIR /build
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web ./
ARG CONTACT=""
RUN VITE_CONTACT="$CONTACT" npm run build

FROM nginx/nginx-unprivileged:stable-alpine AS nginx
COPY nginx/nginx.conf /etc/nginx/nginx.conf
COPY nginx/site.conf.template /etc/nginx/templates/
COPY nginx/16-proxy-ips.envsh /docker-entrypoint.d/
COPY --from=web /build/dist /srv/web
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp/conf NGINX_ENVSUBST_FILTER=^(DOMAIN|PROXY_REAL_IP|PROXY_GEO)$
CMD ["nginx", "-g", "daemon off;"]

FROM python:3.13-slim-bookworm AS app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TZ=Europe/Madrid
WORKDIR /srv
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
USER 10001:10001
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log", "--no-server-header", "--no-proxy-headers", "--limit-concurrency", "40"]
