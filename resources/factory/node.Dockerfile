# The software factory's image (docs/research/software-factory-impl-2.md D23): one image for the web, electron and api
# profiles. src/main/factoryImage.ts builds it from stdin, tagged foreman-factory-node:<hash of this file>, so editing
# it rebuilds. The doctor tests this image and pins its ID; proxy and work containers run that ID.
#
# What it has: Node 24, git, curl and iproute2/netcat (the doctor's probe), Playwright with Chromium, xvfb and the GTK/NSS
# libraries Electron needs, an Electron zip cache, and Claude Code at the version Foreman bundles.
# What it does not have: sudo, gh, any credential. The user is uid 1000 (`ubuntu`), HOME is /vercel, and the container
# runs with a read-only root, so everything below is installed at build time.
#
# The versions are build arguments (tests/factoryImage.test.ts checks them: CLAUDE_CODE_VERSION against the Agent SDK's
# bundled Claude Code, PLAYWRIGHT_VERSION and ELECTRON_VERSION against the starters' lockfiles).
FROM ubuntu:26.04

ENV LANG=C.UTF-8
ARG DEBIAN_FRONTEND=noninteractive
ARG NODE_VERSION=24.24.0
ARG CLAUDE_CODE_VERSION=2.1.354
ARG PLAYWRIGHT_VERSION=1.66.1
ARG ELECTRON_VERSION=45.0.0
ARG VITEST_VERSION=3.2.7
# The acceptance judge's uid: its container runs as this user, the app's as another (a host uid that equals it is refused).
ARG JUDGE_UID=1999

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates curl git iproute2 netcat-openbsd procps unzip xz-utils \
      xvfb xauth \
      libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 \
      libglib2.0-0t64 libgtk-3-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 \
      libxext6 libxfixes3 libxkbcommon0 libxrandr2 libxss1 libxtst6 \
      fonts-liberation fonts-noto-color-emoji && \
    rm -rf /var/lib/apt/lists/*

# Node from nodejs.org at the pinned version (the image tag is this file's hash, so one tag is one Node), checked against its SHASUMS.
RUN case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "No Node build for $(dpkg --print-architecture)" >&2; exit 1 ;; esac && \
    base="https://nodejs.org/dist/v${NODE_VERSION}" && \
    curl -fsSL "$base/SHASUMS256.txt" | grep "linux-${arch}.tar.xz\$" > /tmp/node.sha && \
    file="$(awk '{print $2}' /tmp/node.sha)" && \
    curl -fsSL "$base/$file" -o "/tmp/$file" && \
    (cd /tmp && sha256sum -c node.sha) && \
    tar -xJf "/tmp/$file" --strip-components=1 -C /usr/local --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md && \
    rm -f "/tmp/$file" /tmp/node.sha

# Claude Code at the version Foreman bundles, Playwright with its Chromium (in a path every user can read), and the
# Electron zip cache for the starter's pinned version, filled by Electron's own installer in a throwaway folder.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "playwright@${PLAYWRIGHT_VERSION}" && \
    playwright install chromium && \
    mkdir -p /opt/electron-cache /tmp/electron-warm && cd /tmp/electron-warm && \
    npm init -y >/dev/null && \
    npm install --ignore-scripts --no-audit --no-fund "electron@${ELECTRON_VERSION}" && \
    electron_config_cache=/opt/electron-cache node node_modules/electron/install.js && \
    test -n "$(find /opt/electron-cache -name 'electron-v*.zip' | head -1)" && \
    cd / && rm -rf /tmp/electron-warm && \
    chmod -R a+rX /opt/ms-playwright /opt/electron-cache && \
    npm cache clean --force

# The acceptance judge (docs/research/software-factory-impl-2.md §4.5): the runner and its assertion library at the versions
# above, root-owned in the image, so the candidate's node_modules never supplies them. Verify runs the judge in a container of
# its own (its own process namespace and stdout) as the judge uid, on a read-only folder that holds only Foreman's harness and
# the tests, and calls the runner by absolute path. /node_modules lets a test file under /work resolve '@playwright/test' and
# 'vitest' to this copy.
RUN useradd --uid ${JUDGE_UID} --no-create-home --shell /usr/sbin/nologin factory-judge && \
    mkdir -p /opt/factory-judge && cd /opt/factory-judge && \
    npm init -y >/dev/null && \
    npm install --no-audit --no-fund --ignore-scripts "@playwright/test@${PLAYWRIGHT_VERSION}" "vitest@${VITEST_VERSION}" && \
    ln -s /opt/factory-judge/node_modules /node_modules && \
    chown -R root:root /opt/factory-judge && chmod -R a+rX,go-w /opt/factory-judge && \
    test "$(node -p "require('/opt/factory-judge/node_modules/vitest/package.json').version")" = "${VITEST_VERSION}" && \
    npm cache clean --force

# The user every command runs as: uid 1000, no sudo.
RUN id ubuntu >/dev/null 2>&1 || useradd --uid 1000 --create-home --shell /bin/bash ubuntu && \
    install -d -o ubuntu -g ubuntu /vercel && \
    rm -rf /run/user && \
    usermod --home /vercel --shell /bin/bash ubuntu

ENV HOME=/vercel
ENV SHELL=/bin/bash
ENV electron_config_cache=/opt/electron-cache
USER ubuntu
WORKDIR /work

RUN node --version && /opt/factory-judge/node_modules/.bin/playwright --version && /opt/factory-judge/node_modules/.bin/vitest --version >/dev/null && npm --version && git --version && claude --version && xvfb-run --help >/dev/null && \
    ! command -v sudo && ! command -v gh

CMD ["sleep", "infinity"]
