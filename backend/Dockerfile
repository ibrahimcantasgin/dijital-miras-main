FROM node:20.11.0-alpine

WORKDIR /app

# argon2 native build araçları (gerekirse)
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm install --omit=dev

COPY src ./src

# Kök olmayan kullanıcıyla çalıştır
RUN addgroup -S dm && adduser -S dm -G dm
USER dm

EXPOSE 4000
CMD ["node", "src/index.js"]
