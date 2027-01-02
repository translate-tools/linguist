FROM ghcr.io/puppeteer/puppeteer:26.3.0

# The base image already contains Chrome for Testing and all system libraries.
# Prevent the puppeteer package install from downloading another browser copy.
ENV PUPPETEER_SKIP_DOWNLOAD=true

USER root
WORKDIR /app/e2e

COPY e2e/package*.json ./
RUN if [ -f package-lock.json ]; then \
		npm ci --no-audit --no-fund; \
	else \
		npm install --no-audit --no-fund; \
	fi

COPY e2e ./
RUN chown -R pptruser:pptruser /app/e2e

USER pptruser
WORKDIR /app/e2e

CMD ["npm", "test"]
