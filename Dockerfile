FROM node:22-slim
WORKDIR /app
COPY package.json server.js studio-sync.js ./
COPY studio ./studio
COPY testorgs ./testorgs
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data TRUST_PROXY=1
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
