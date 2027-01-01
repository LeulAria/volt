# Volt Web: the control plane and the browser client it serves.
# Build the client first (`npm run build`), then: docker build -t volt-web apps/volt-web
FROM node:24-alpine
WORKDIR /app
COPY package.json ./
# The control plane needs `ws` and nothing else: the WebRTC stack belongs to the desktop's bridge.
RUN node -e "const p=require('./package.json');delete p.devDependencies;delete p.optionalDependencies;require('fs').writeFileSync('package.json',JSON.stringify(p))" \
	&& npm install --omit=dev --no-audit --no-fund \
	&& mkdir -p /data && chown node:node /data
COPY bin/volt-web.mjs bin/
COPY src/server src/server
COPY src/shared src/shared
COPY dist/web dist/web
USER node
ENV NODE_ENV=production VOLT_WEB_HOST=0.0.0.0 VOLT_WEB_PORT=8787 VOLT_WEB_DATA=/data NODE_NO_WARNINGS=1
VOLUME /data
EXPOSE 8787
CMD ["node", "bin/volt-web.mjs", "serve"]
