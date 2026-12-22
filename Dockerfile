FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY servidor ./servidor
COPY publico ./publico
# Arranca como administrador solo para preparar /datos y enseguida pasa al usuario 1000, sin privilegios
ENV USUARIO=1000 CARPETA_DATOS=/datos
CMD ["node", "servidor/index.js"]
