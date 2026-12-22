ARG EXIST_VERSION=[[ $docker?eXist ]]
ARG BUILD=local

# Latest published releases. Cloning master and running ant packages
# jinks-templates as 1.0.0 and tei-publisher-lib at the version on the default
# branch, both behind the GitHub releases.
FROM ghcr.io/eeditiones/builder:latest AS libs

WORKDIR /tmp

ADD https://github.com/eeditiones/jinks-templates/releases/latest/download/jinks-templates.xar /tmp/004.xar

# Asset name includes the version. The atom feed changes when a release is published.
ADD https://github.com/eeditiones/tei-publisher-lib/releases.atom /tmp/tei-publisher-lib.atom
RUN set -eu; \
    url=$(curl -fsSL https://api.github.com/repos/eeditiones/tei-publisher-lib/releases/latest \
        | grep -o 'https://github.com/eeditiones/tei-publisher-lib/releases/download/[^"]*\.xar' \
        | head -1); \
    test -n "$url"; \
    curl -fsSL -L -o /tmp/005.xar "$url"; \
    rm /tmp/tei-publisher-lib.atom

# START STAGE 1
FROM ghcr.io/eeditiones/builder:latest AS builder

ARG ROUTER_VERSION=[[ $docker?roaster ]]
[% if some $dep in $pkg?dependencies?* satisfies $dep?package = "http://existsolutions.com/ns/jwt" %]
ARG JWT_VERSION=[[ $docker?jwt ]]
[% endif %]
[% if some $dep in $pkg?dependencies?* satisfies $dep?package = "http://expath.org/ns/crypto" %]
ARG CRYPTO_VERSION=[[ $docker?crypto ]]
[% endif %]

WORKDIR /tmp

[% if "docs" = $context?profiles?* %]
# Build tei-publisher-app with local webcomponents (only for docs blueprint)
COPY . [[$pkg?abbrev]]/
RUN  cd  [[$pkg?abbrev]] \
    && sed -i 's/$config:webcomponents :=.*;/$config:webcomponents := "local";/' modules/config.xqm \
    && ant xar-local
[% else %]
# Build app inside container
COPY . [[$pkg?abbrev]]/
RUN  cd  [[$pkg?abbrev]] \
    && ant
[% endif %]

ADD https://exist-db.org/exist/apps/public-repo/public/roaster-${ROUTER_VERSION}.xar 001.xar
[% if some $dep in $pkg?dependencies?* satisfies $dep?package = "http://existsolutions.com/ns/jwt" %]
ADD http://exist-db.org/exist/apps/public-repo/public/jwt-${JWT_VERSION}.xar 002.xar
[% endif %]
[% if some $dep in $pkg?dependencies?* satisfies $dep?package = "http://expath.org/ns/crypto" %]
ADD https://exist-db.org/exist/apps/public-repo/public/expath-crypto-module-${CRYPTO_VERSION}.xar 003.xar
[% endif %]

[% if exists($docker?externalXar) %]
# Additional external XAR dependencies
[% for $fileName in map:keys($docker?externalXar) %]
[% if ($docker?externalXar($fileName) instance of map(*) and exists($docker?externalXar($fileName)?token)) %]
# Private repository - using BuildKit secret: [[ string($docker?externalXar($fileName)?token) ]]
RUN --mount=type=secret,id=[[ string($docker?externalXar($fileName)?token) ]] \
    TOKEN=$(cat /run/secrets/[[ string($docker?externalXar($fileName)?token) ]]) && \
    curl -H "Authorization: token $TOKEN" -L -o [[ $fileName ]].xar "[[ string(if ($docker?externalXar($fileName) instance of xs:string) then $docker?externalXar($fileName) else $docker?externalXar($fileName)?url) ]]"
[% else %]
# Public repository
ADD [[ string(if ($docker?externalXar($fileName) instance of xs:string) then $docker?externalXar($fileName) else $docker?externalXar($fileName)?url) ]] [[ $fileName ]].xar
[% endif %]
[% endfor %]
[% endif %]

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
ONBUILD COPY --from=builder /tmp/[[$pkg?abbrev]]/build/*.xar /exist/autodeploy/006.xar
ONBUILD COPY --from=conf /tmp/conf_prod.xml /exist/etc/conf.xml
ONBUILD COPY --from=conf /tmp/web_prod.xml /exist/etc/webapp/WEB-INF/web.xml

# TODO(DP): Tagging scheme add EXIST_VERSION to the tag
FROM  ghcr.io/jinntec/base:release AS build_prod

# NOTE the start URL http://localhost:8080/exist/apps/[[$pkg?abbrev]]/index.html 
ARG PUBLISHER_VERSION

ARG USR=nonroot
USER ${USR}

# Copy latest release of EXPATH dependencies
# DP: see Jinntec/tp-app-base#4
ONBUILD COPY --from=libs --chown=${USR} /tmp/004.xar /exist/autodeploy/004.xar
ONBUILD COPY --from=libs --chown=${USR} /tmp/005.xar /exist/autodeploy/005.xar

# This assumes that a local xar file is persent for building production images
COPY --chown=${USR} ./build/*.xar /exist/autodeploy/

FROM build_${BUILD}

ARG USR
USER ${USR}

WORKDIR /exist

# ARG ADMIN_PASS=none

ARG CACHE_MEM
ARG MAX_BROKER
ARG JVM_MAX_RAM_PERCENTAGE
ARG HTTP_PORT=[[$docker?ports?http]]
ARG HTTPS_PORT=[[$docker?ports?https]]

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