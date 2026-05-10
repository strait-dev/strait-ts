FROM oven/bun:1 AS base
WORKDIR /app
COPY package.json ./
RUN bun install --production
COPY . .
CMD ["bun", "run", "index.ts"]
