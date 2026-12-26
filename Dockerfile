FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json client.tsx server.js store.js api.test.js ./
RUN npm run build && npm test

FROM node:24-bookworm-slim
ENV HOST=0.0.0.0 PORT=4180
WORKDIR /app
COPY package.json server.js store.js index.html style.css ./
COPY --from=build /app/dist ./dist
USER node
EXPOSE 4180
CMD ["node", "server.js"]
