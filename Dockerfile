ARG EXIST_VERSION=release
ARG BUILD=local
ARG PUBLISHER_VERSION=10.0.0

# Latest published releases, not a git clone. `ant` on master packages
# jinks-templates as 1.0.0 (the real version is applied only by semantic-release)
# and tei-publisher-lib at the version committed on the default branch, which
# lags the GitHub release.
FROM ghcr.io/eeditiones/builder:latest AS libs

WORKDIR /tmp

# Stable asset name. ADD rechecks the URL and keeps this layer when the xar is unchanged.
ADD https://github.com/eeditiones/jinks-templates/releases/latest/download/jinks-templates.xar /tmp/004.xar

# The asset name includes the version (tei-publisher-lib-6.1.2.xar). The atom
# feed changes when a release is published, which reruns the download below.
ADD https://github.com/eeditiones/tei-publisher-lib/releases.atom /tmp/tei-publisher-lib.atom
RUN set -eu; \
    url=$(curl -fsSL https://api.github.com/repos/eeditiones/tei-publisher-lib/releases/latest \
        | grep -o 'https://github.com/eeditiones/tei-publisher-lib/releases/download/[^"]*\.xar' \
        | head -1); \
    test -n "$url"; \
    curl -fsSL -L -o /tmp/005.xar "$url"; \
    rm /tmp/tei-publisher-lib.atom

FROM ghcr.io/eeditiones/builder:latest AS builder

ARG ROUTER_VERSION=2.1.4
ARG CRYPTO_VERSION=6.0.1
ARG JWT_VERSION=2.0.2

WORKDIR /tmp

# Build Jinks
# TODO(DP): needs to be xar local
COPY . jinks/
RUN  cd jinks \
    && ant

ADD https://exist-db.org/exist/apps/public-repo/public/expath-crypto-module-${CRYPTO_VERSION}.xar 001.xar
ADD https://exist-db.org/exist/apps/public-repo/public/roaster-${ROUTER_VERSION}.xar 002.xar
ADD https://exist-db.org/exist/apps/public-repo/public/jwt-${JWT_VERSION}.xar 003.xar

# Hardened eXist configuration, using the same stylesheets as ghcr.io/jinntec/base:
# REST directory listing hidden, XQuery and XUpdate submission disabled,
# RESTXQ off, no guest fallback for XML-RPC.
FROM duncdrum/existdb:${EXIST_VERSION} AS exist_conf

FROM debian:13-slim AS conf
RUN apt-get update \
    && apt-get install -y --no-install-recommends xsltproc \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /tmp
COPY --from=exist_conf /exist/etc/conf.xml conf.xml
COPY --from=exist_conf /exist/etc/webapp/WEB-INF/web.xml web.xml
ADD https://raw.githubusercontent.com/Jinntec/tp-app-base/main/xslt/conf-transform.xsl conf-transform.xsl
ADD https://raw.githubusercontent.com/Jinntec/tp-app-base/main/xslt/web-transform.xsl web-transform.xsl
# Since 6.4.2, eXist ships the XSL-FO module commented out: jinks and its apps need it for PDF output
RUN set -eu; \
    xsltproc conf-transform.xsl conf.xml > conf_prod.xml; \
    xsltproc web-transform.xsl web.xml > web_prod.xml; \
    perl -0pi -e 's{<!--\s*(<module uri="http://exist-db.org/xquery/xslfo"\s.*?</module>)\s*-->}{$1}s' conf_prod.xml; \
    perl -0ne 's/<!--.*?-->//gs; exit(m{<module uri="http://exist-db.org/xquery/xslfo"} ? 0 : 1)' conf_prod.xml \
        || { echo "xslfo module is not enabled" >&2; exit 1; }; \
    for p in xquery-submission xupdate-submission; do \
        grep -A1 "<param-name>$p</param-name>" web_prod.xml | grep -q '>disabled<' \
            || { echo "$p is not disabled" >&2; exit 1; }; \
    done; \
    grep -A1 '<param-name>hidden</param-name>' web_prod.xml | grep -q '>true<' \
        || { echo "hidden is not true" >&2; exit 1; }

FROM duncdrum/existdb:${EXIST_VERSION} AS build_local

ARG USR=root
USER ${USR}

ONBUILD COPY --from=builder /tmp/*.xar /exist/autodeploy/
ONBUILD COPY --from=libs /tmp/004.xar /exist/autodeploy/004.xar
ONBUILD COPY --from=libs /tmp/005.xar /exist/autodeploy/005.xar
ONBUILD COPY --from=builder /tmp/jinks/build/*.xar /exist/autodeploy/006.xar
ONBUILD COPY --from=conf /tmp/conf_prod.xml /exist/etc/conf.xml
ONBUILD COPY --from=conf /tmp/web_prod.xml /exist/etc/webapp/WEB-INF/web.xml

# TODO(DP): Tagging scheme add EXIST_VERSION to the tag
FROM  ghcr.io/jinntec/base:release AS build_prod

# NOTE the start URL http://localhost:8080/exist/apps/tei-publisher/index.html
ARG PUBLISHER_VERSION

ARG USR=nonroot
USER ${USR}

# Copy EXPATH dependencies
ONBUILD ADD --chown=${USR} http://exist-db.org/exist/apps/public-repo/public/tei-publisher-${PUBLISHER_VERSION}.xar /exist/autodeploy


FROM build_${BUILD}

ARG USR
USER ${USR}

WORKDIR /exist

# ARG ADMIN_PASS=none

ARG CACHE_MEM
ARG MAX_BROKER
ARG JVM_MAX_RAM_PERCENTAGE
ARG HTTP_PORT=8080
ARG HTTPS_PORT=8443

ARG NER_ENDPOINT=http://localhost:8001
ARG CONTEXT_PATH=auto
ARG PROXY_CACHING=false

ENV JDK_JAVA_OPTIONS="\
    -Dteipublisher.ner-endpoint=${NER_ENDPOINT} \
    -Dteipublisher.context-path=${CONTEXT_PATH} \
    -Dteipublisher.proxy-caching=${PROXY_CACHING}"

# pre-populate the database by launching it once and change default pw
RUN [ "java", "org.exist.start.Main", "client", "--no-gui",  "-l", "-u", "admin", "-P", "" ]

EXPOSE ${HTTP_PORT} ${HTTPS_PORT}
