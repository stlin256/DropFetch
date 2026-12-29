# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    DATA_DIR=/var/lib/dropfetch \
    INBOX_DIR=/srv/dropfetch

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force

COPY src ./src
COPY public ./public

# Make the copied application readable by the node user even when the checkout
# uses a restrictive umask. The image itself remains owned by root.
RUN chmod -R a+rX src public package.json package-lock.json

RUN install -d -o node -g node -m 0700 /var/lib/dropfetch \
    && install -d -o node -g node -m 0750 /srv/dropfetch

USER node

EXPOSE 4193

# The application checks the Host header against PUBLIC_URL. Node's fetch API
# does not reliably send an overridden Host header, so use node:http here.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "const http=require('node:http');const u=new URL(process.env.PUBLIC_URL);const req=http.request({host:process.env.LISTEN_HOST||'127.0.0.1',port:Number(process.env.LISTEN_PORT||4193),path:'/healthz',headers:{host:u.host}},res=>{res.resume();process.exit(res.statusCode===200?0:1)});req.setTimeout(4000,()=>{req.destroy();process.exit(1)});req.on('error',()=>process.exit(1));req.end();"]

CMD ["node", "src/server.mjs"]
