# Build with scripts/liftie-worker as the context. Only parser code and
# locked dependencies are copied. The runtime has no host mounts or network.
FROM node:22-alpine
WORKDIR /parser
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY vendor/liftie ./vendor/liftie
COPY core.mjs parse.mjs operator-data.mjs parse-stdin.mjs ./
# Ensure copied files and directories stay readable/traversable by 65534:65534
# when the build context comes from a umask 077 checkout; files stay root-owned.
RUN chmod -R a+rX package.json package-lock.json vendor core.mjs parse.mjs operator-data.mjs parse-stdin.mjs
USER 65534:65534
ENTRYPOINT ["/bin/busybox","timeout","-s","KILL","18","node","--disallow-code-generation-from-strings","parse-stdin.mjs"]
