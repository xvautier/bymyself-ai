ARG CADDY_BASE=caddy:2-alpine
FROM ${CADDY_BASE}

RUN if [ -n "$(getcap /usr/bin/caddy)" ]; then setcap -r /usr/bin/caddy; fi
COPY --chmod=0644 Caddyfile.site /etc/caddy/Caddyfile
COPY --chmod=0644 site/index.html site/trust.html site/specs.html site/styles.css site/icon.png site/app.js site/releases.json /srv/
COPY --chmod=0644 site/concept-one.webp site/concept-living.webp site/concept-service.webp /srv/
COPY site/source/ /srv/source/
RUN chmod 0755 /srv/source && chmod 0644 /srv/source/BYMYSELF.ai-source.zip /srv/source/BYMYSELF.ai-source.zip.sha256

ENV XDG_CONFIG_HOME=/tmp XDG_DATA_HOME=/tmp PORT=3000
USER 65532:65532
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=2s --start-period=3s CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/health"
