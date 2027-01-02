FROM ghcr.io/puppeteer/puppeteer:26.3.0

# The base image already contains Chrome for Testing and all system libraries.
# Prevent the puppeteer package install from downloading another browser copy.
ENV PUPPETEER_SKIP_DOWNLOAD=true

USER root
WORKDIR /app/e2e

# ffmpeg encodes session recordings (E2E_RECORD=1)
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ffmpeg \
	&& rm -rf /var/lib/apt/lists/*

COPY e2e/package*.json ./
RUN npm install --no-audit --no-fund

COPY e2e ./
RUN chown -R pptruser:pptruser /app/e2e

USER pptruser
WORKDIR /app/e2e

CMD ["npm", "test"]
