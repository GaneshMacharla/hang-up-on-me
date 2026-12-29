FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY web ./web
RUN mkdir data && chown node:node data
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]
