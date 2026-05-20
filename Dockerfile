FROM node:20-alpine

RUN npm install -g pnpm

WORKDIR /app

COPY package.json pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

RUN pnpm run build

EXPOSE 3000

CMD ["node", "dist/server.js"]
