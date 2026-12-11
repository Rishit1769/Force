# FORCE container mode (experimental): FORCE, Claude Code and Codex in one
# unprivileged container. No credentials, host files or workers are included.
FROM node:24-bookworm-slim
ARG CLAUDE_CODE_VERSION=2.1.345
ARG CODEX_VERSION=0.173.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates git procps ripgrep \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force
COPY package.json /opt/force/package.json
COPY bin /opt/force/bin
COPY src /opt/force/src
COPY runtime /opt/force/runtime
COPY workflow /opt/force/workflow
COPY docs/implementation-plan.md /opt/force/docs/implementation-plan.md
RUN chmod 0755 /opt/force/bin/force && ln -s /opt/force/bin/force /usr/local/bin/force
USER node
WORKDIR /workspace
