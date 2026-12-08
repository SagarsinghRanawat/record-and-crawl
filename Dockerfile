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
CMD ["npm", "run", "check"]
