FROM node:24-bookworm-slim
ENV NODE_ENV=production DIR_DATOS=/app/datos ORT_DISABLE_TELEMETRY=1
WORKDIR /app
# Sin controladores de tarjeta de video: el VPS reconoce las fotos con el procesador.
ENV ONNXRUNTIME_NODE_INSTALL=skip
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force \
 && rm -rf node_modules/onnxruntime-node/bin/napi-v6/darwin node_modules/onnxruntime-node/bin/napi-v6/win32
COPY scripts/modelo.js ./scripts/modelo.js
RUN node scripts/modelo.js
COPY server ./server
COPY public ./public
RUN mkdir datos && chown node:node datos
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:3000/salud').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/index.js"]
