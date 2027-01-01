# The external device: a real Chromium on its own private network, driven by Playwright.
FROM mcr.microsoft.com/playwright:v1.56.1-noble
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 iputils-ping traceroute iptables && rm -rf /var/lib/apt/lists/*
WORKDIR /device
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY agent.mjs ./
CMD ["node", "agent.mjs"]
