FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV TRUEDAY_DATA_DIR=/app/data
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm install -g tsx
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/server ./server
COPY --from=builder /app/client/dist ./client/dist
RUN mkdir -p /app/data
EXPOSE 8080
CMD ["tsx", "server/index.ts"]
