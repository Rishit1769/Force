# force-worker: isolated DeepSeek worker sandbox (tools only; no credentials, no model access).
FROM node:22-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3-venv python3-pip ripgrep jq \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@9.15.9 \
 && npm cache clean --force \
 && rm -f /usr/bin/sudo /usr/bin/su 2>/dev/null; true
ENV PIP_INDEX_URL=http://force-proxy:8080/pypi/simple/ \
    PIP_TRUSTED_HOST=force-proxy \
    NPM_CONFIG_REGISTRY=http://force-proxy:8080/npm/ \
    npm_config_registry=http://force-proxy:8080/npm/ \
    PNPM_CONFIG_REGISTRY=http://force-proxy:8080/npm/ \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    PNPM_HOME=/tmp/pnpm \
    PIP_DISABLE_PIP_VERSION_CHECK=1
LABEL org.force.role=worker
