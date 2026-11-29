ARG CADDY_BASE=caddy:2-alpine
FROM ${CADDY_BASE}

RUN if [ -n "$(getcap /usr/bin/caddy)" ]; then setcap -r /usr/bin/caddy; fi
COPY Caddyfile.site /etc/caddy/Caddyfile
COPY site/index.html site/styles.css site/themes.css site/spatial.css site/icon.png site/app.js site/spatial.js site/releases.json /srv/
COPY site/source/ /srv/source/

ENV XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp PORT=3000
USER 65532:65532
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=2s --start-period=3s CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health"
