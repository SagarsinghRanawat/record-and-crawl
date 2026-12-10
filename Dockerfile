# Playwright base image ships Chromium + system deps. Its tag MUST equal the exact playwright version in package.json.
FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY fixtures ./fixtures
COPY spikes ./spikes
RUN npm ci
COPY . .
RUN npm run build
# Until the CLI lands (Phase 9), the container runs the full check suite.
# Chrome cannot use its sandbox as root; the Playwright image's own user can. Run the image with
#   docker run --ipc=host --security-opt seccomp=docker/seccomp_profile.json <image>
# so Docker allows the sandbox (the default seccomp profile blocks it).
RUN chown -R pwuser:pwuser /app
USER pwuser
CMD ["npm", "run", "check"]
