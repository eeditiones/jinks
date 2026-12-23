xquery version "3.1";

module namespace static="http://tei-publisher.com/jinks/static";

import module namespace tmpl="http://e-editiones.org/xquery/templates";
import module namespace cpy="http://tei-publisher.com/library/generator/copy";
import module namespace http="http://expath.org/ns/http-client" at "java:org.exist.xquery.modules.httpclient.HTTPClientModule";
import module namespace path="http://tei-publisher.com/jinks/path";

declare namespace xhtml="http://www.w3.org/1999/xhtml";

declare variable $static:ERROR_PART_LOAD_FAILED := QName("http://tei-publisher.com/jinks/static", "part-load-failed");
declare variable $static:ERROR_LOAD_FAILED := QName("http://tei-publisher.com/jinks/static", "load-failed");

declare variable $static:ERROR_NETWORK_DENIED := QName("http://tei-publisher.com/jinks/static", "network-denied");

(:~
 : Like http:send-request, but if eXist refuses network access for the current user (since
 : eXist-db 6.4.2), raise an error explaining what to do instead of a bare "Permission denied".
 :)
declare %private function static:send-request($request as element(http:request)) {
    try {
        http:send-request($request)
    } catch * {
        if (contains($err:description, "Permission denied: network access")) then
            let $user := (sm:id()//sm:effective/sm:username, sm:id()//sm:real/sm:username)[1]/string()
            return
                error($static:ERROR_NETWORK_DENIED,
                    "The static generator needs to load " || $request/@href || ", but the server is not " ||
                    "allowed to connect to it on behalf of user '" || $user || "'. Since eXist-db 6.4.2, only " ||
                    "members of the dba group, or of the group named by the network-access-group attribute " ||
                    "of the xquery element in eXist's etc/conf.xml, may let the server access the network. " ||
                    "Run the generator as a dba user, or have an administrator add the user to that group " ||
                    "(system-network by default).")
        else
            error($err:code, $err:description, $err:value)
    }
};

(:~
 : The text of an HTTP response body. eXist 7's EXPath HTTP client returns a JSON or other
 : text body as xs:string, as the EXPath HTTP Client spec has it; eXist 6's returned it as
 : xs:base64Binary.
 :)
declare %private function static:body-text($body as item()) as xs:string {
    if ($body instance of xs:string) then
        $body
    else
        util:binary-to-string(xs:base64Binary($body))
};

declare function static:preload-view($context as map(*), $config as map(*)) {
    let $path := path:mkcol($context, $config?path)
    let $entries := static:preload-view-next($context, $config, (), $path, 1)
    return
        static:save-index($path || "/index.json", $entries)
};

declare %private function static:preload-view-next($context as map(*), $config as map(*), $root as xs:string?, 
    $outputPath as xs:string, $counter as xs:integer) {
    let $json := static:load-part($context, $config?path, map:merge((map { "root": $root }, $config), map { "duplicates": "use-last" }))
    let $outputFile := $config?id || "-" || $counter || ".json"
    let $stored := xmldb:store(
        $outputPath, 
        $outputFile, 
        serialize($json, map { "method": "json", "indent": true() }), 
        "application/json"
    )
    return
        if ($json?next) then (
            static:preload-view-next($context, $config, $json?next, $outputPath, $counter + 1),
            map:entry($json?key, $outputFile)
        ) else 
            ()
};

declare function static:save-index($path as xs:string, $entries as map(*)*) {
    let $oldMap :=
        if (util:binary-doc-available($path)) then
            parse-json(util:binary-doc($path))
        else
            ()
    let $newMap := map:merge(($oldMap, $entries), map { "duplicates": "use-last" })
    return
        xmldb:store(
            path:parent($path), 
            path:basename($path), 
            serialize($newMap, map { "method": "json", "indent": true() }), 
            "application/json"
        )[2]
};

(:~
 : Paginate a document outputting HTML for each page.
 :
 : Process the document at the given path and break it up into pages, storing each page as a separate index.html file
 : in a directory. The output directory path is determined by the string returned by $targetPathGen.
 :
 : The function calls the `/api/parts/{path}/json` endpoint of the application to retrieve the pages. This means
 : the actual pagination algorithm is determined by the application.
 : @param $context The context map passed to templating when expanding the template
 : @param $config An array of part configurations 
 : @param $template The path to the template to use for rendering the pages
 : @param $targetPathGen A function that generates the target path for each page. The function is passed the context
 : and the page number as arguments.
 :)
declare function static:paginate($context as map(*), $config as array(*), $template as xs:string,
    $targetPathGen as function(*)) {
    static:next-page($context, $config, (), $template, 1, $targetPathGen)
};

(:~
 : Recursively load the parts of the document using the part configuration with id "default" as the main part.
 :)
declare %private function static:next-page($context as map(*), $parts as array(map(*)+), 
    $root as xs:string?, $template as xs:string,
    $count as xs:int, $targetPathGen as function(*)) {
    let $json := map:merge((
        for $part in $parts?*
        let $data := static:load-part(
            $context, 
            $part?path, 
            map:merge((
                map {
                    "root": $root,
                    "user.context-path": $context?context-path,
                    "user.static": true()
                },
                $part
            ), map { "duplicates": "use-last" })
        )
        return
            map:entry(head(($part?id, "default")), $data)
    ), map { "duplicates": "use-last" })
    let $templateContent := cpy:resource-as-string($context, $template)?content
    let $output :=
        tmpl:process(
            $templateContent, 
            map:merge((
                $context,
                map {
                    "pagination": map {
                        "page": $count
                    },
                    "parts": $json
                }
            ), map { "duplicates": "use-last" }),
            map {
                "plainText": false(),
                "resolver": cpy:resource-as-string($context, ?)
            }
        )
    let $targetPath := path:resolve-path($context?target, $targetPathGen($context, $count))
    let $nil := (
        path:mkcol($context, $targetPath),
        xmldb:store(
            $targetPath, 
            "index.html",
            $output,
            "text/html"
        )
    )
    return (
        map {
            "type": "static:paginate",
            "message": "Template " || $template || "; target: " || $targetPath
        },
        if ($json?default?next) then
            static:next-page($context, $parts, $json?default?next, $template, $count + 1, $targetPathGen)
        else 
            ()
    )
};

declare %private function static:load-part($context as map(*), $path as xs:string, $params as map(*)) {
    let $mergedParams := map:merge((
        map {
            "view": $context?defaults?view,
            "odd": $context?defaults?odd,
            "serialize": "xml"
        },
        for $param in map:keys($params)[not(. = ('path', 'id'))]
        return
            map:entry($param, $params($param))
    ), map { "duplicates": "use-last" })
    let $urlParams := static:params-to-query($mergedParams)
    let $request := 
        <http:request method="GET" 
            href="{$context?base-uri}/api/parts/{encode-for-uri($path)}/json?wrap=false&amp;{$urlParams}"/>
    let $_ := util:log("INFO", ("<static> load part: ", $request/@href/string()))
    let $response := static:send-request($request)
    return
        if ($response[1]/@status = 200) then
            let $data := static:body-text($response[2])
            let $json := parse-json($data)
            let $parsed := map:merge((
                $json,
                map {
                    "content": parse-xml-fragment($json?content),
                    "footnotes": parse-xml-fragment($json?footnotes),
                    "path": $path,
                    "key": static:compute-key($mergedParams)
                }
            ), map { "duplicates": "use-last" })
            return
                map:merge(($parsed, map { "key": static:compute-key($mergedParams) }), map { "duplicates": "use-last" })
        else
            error($static:ERROR_PART_LOAD_FAILED, $response[1]/@status)
};

declare %private function static:params-to-query($params as map(*)) {
    string-join(
        for $key in map:keys($params)
        return
            concat($key, "=", encode-for-uri($params($key))),
        "&amp;"
    )
};

declare function static:compute-key($params as map(*)) {
    string-join(
        for $key in map:keys($params)[not(. = ('serialize'))]
        order by $key
        return
            concat($key, "=", $params($key)),
        "&amp;"
    )
};

(:~
 : Load a resource from a URL and return the content.
 :
 : The function sends a GET request to the given URL and returns the content.
 :
 : @param $url The URL of the resource to load
 :)
declare function static:load($url as xs:string) {
    static:load((), $url, ())
};

(:~
 : Load a resource from a URL and either returns the content or stores it in the database.
 :
 : The function sends a GET request to the given URL and stores the response in the database. The target path
 : is determined by the $target parameter. If no target is specified, the function will return the response content.
 :
 : @param $context The context map used to resolve relative URLs
 : @param $url The URL of the resource to load
 : @param $target The target path in the database. If relative, it will be resolved against context?target. If empty, the function will return the content.
 : @return The content of the resource or the target path if $target is specified.
 :)
declare function static:load($context as map(*)?, $url as xs:string, $target as xs:string?) {
    let $request := 
        <http:request method="GET" href="{$url}"/>
    let $response := static:send-request($request)
    return
        if ($response[1]/@status = 200) then (
            let $contentType := $response[1]/http:header[@name="content-type"]/@value
            return
                if ($target) then (
                    map {
                        "type": "static:load",
                        "message": $url
                    },
                    let $targetPath := 
                        if (exists($context)) then path:resolve-path($context?target, $target) else $target
                    return
                        switch ($contentType)
                            case "application/json" return
                                xmldb:store-as-binary(path:parent($targetPath), path:basename($targetPath), static:body-text($response[2]))[2]
                            default return
                                xmldb:store(path:parent($targetPath), path:basename($targetPath), $response[2])[2]
                ) else
                    switch ($contentType)
                        case "application/json" return
                            let $data := static:body-text($response[2])
                            return
                                parse-json($data)
                        case "text/html" return (
                            head(($response[2]//*:body/node(), $response[2]/*))
                            => static:strip-namespaces()
                        )
                        default return
                            $response[2]
        ) else
            error($static:ERROR_LOAD_FAILED, "URI: " || $url || ": " || $response[1]/@status)
};

(:~
 : Strip all namespaces from the given nodes. Needed because http:send-request may return xhtml.
 :)
declare %private function static:strip-namespaces($nodes as node()*) {
    for $node in $nodes
    return
        typeswitch ($node)
            case element() return
                element { local-name($node) } {
                    $node/@*,
                    static:strip-namespaces($node/node())
                }
            case document-node() return
                static:strip-namespaces($node/node())
            default return
                $node
};

(:~
 : Split the input sequence into chunks of $batchSize items and render each chunk using a template.
 :
 : @param $context The context map passed to the template when expanding the template
 : @param $input The input sequence to split
 : @param $batchSize The maximum size of each batch
 : @param $template The path to the template to use for rendering each batch
 : @param $targetPathGen A function that generates the target path for each batch. The function is passed the context
 : and the batch number as arguments.
 :)
declare function static:split($context as map(*), $input as item()*, $batchSize as xs:integer, 
    $template as xs:string, $targetPathGen as function(*)) {
    let $chunks :=
        for $p at $page in 0 to count($input) idiv $batchSize
        return map {
            "page": $page,
            "data": array { subsequence($input, $p * $batchSize + 1, $batchSize) }
        }
    return
        static:split($context, $chunks, $template, $targetPathGen)
};

declare function static:split($context as map(*), $chunks as map(*)*, $template as xs:string, $targetPathGen as function(*)) {
    let $templateContent := cpy:resource-as-string($context, $template)?content
    for $chunk in $chunks
    let $output :=
        tmpl:process(
            $templateContent, 
            map:merge((
                $context,
                map {
                    "pagination": map {
                        "page": $chunk?page,
                        "all": $chunks
                    },
                    "content": 
                        for $chunk in $chunk?data?*
                        return map:merge((
                            $chunk,
                            map {
                                "content":
                                    let $contentChunks :=
                                        if ($chunk?content instance of array(*)) then
                                            $chunk?content
                                        else
                                            array { $chunk?content }
                                    for $content in $contentChunks?*
                                    return
                                        parse-xml-fragment($content)
                            }
                        ), map { "duplicates": "use-last" })
                }
            ), map { "duplicates": "use-last" }),
            map {
                "plainText": false(),
                "resolver": cpy:resource-as-string($context, ?)
            }
        )
    let $targetPath := path:resolve-path($context?target, $targetPathGen($context, $chunk?page))
    return (
        map {
            "type": "static:split",
            "message": "Writing "|| $targetPath
        },
        path:mkcol($context, $targetPath),
        xmldb:store(
            $targetPath,
            "index.html",
            $output,
            "text/html"
        )[2]
    )
};

declare function static:index($context as map(*), $input as item()*, $collectionConfig as map(*)) {
    if ($collectionConfig?index) then
        let $lines :=
            for $doc in $input
            let $href := $context?base-uri || '/api/static/' || encode-for-uri($doc?path) || "/" || $collectionConfig?index ||
                "?prefix=" || $collectionConfig?path-prefix
            let $request :=
                <http:request method="GET" href="{$href}"/>
            let $response := static:send-request($request)
            return
                if ($response[1]/@status = 200) then
                    let $data := static:body-text($response[2])
                    return
                        parse-json($data)?* ! serialize(., map { "method": "json", "indent": false() })
                else
                    error($static:ERROR_LOAD_FAILED, "Failed to load index data for " || $doc?path)
        let $jsonPath := path:resolve-path($context?target, '/index.jsonl')
        let $current-contents := 
            if (util:binary-doc-available($jsonPath)) then
                unparsed-text-lines($jsonPath)
            else
                ()
        let $new-contents := string-join(($current-contents, $lines), "&#10;")
        return
            xmldb:store($context?target, "index.jsonl", $new-contents, "application/jsonl")[2]
    else
        ()
};

(:~
 : Redirect the user to a new page. The function generates an HTML page with a meta refresh tag that redirects the
 : user to the new page.
 :
 : @param $context The context map used to resolve relative paths
 : @param $target The target path in the database. If relative, it will be resolved against context?target.
 : @param $redirectTo The URL to redirect to
 :)
declare function static:redirect($context as map(*), $target as xs:string, $redirectTo as xs:string) {
    let $targetPath := path:resolve-path($context?target, $target)
    let $html :=
        <html lang="en">
            <head>
                <meta charset="UTF-8"/>
                <meta http-equiv="refresh" content="0; url={$redirectTo}"/>
                <title>Redirecting...</title>
            </head>
            <body>
                <p>If you are not redirected automatically, follow this <a href="{$redirectTo}">link to the new page</a>.</p>
            </body>
        </html>
    return
        xmldb:store($targetPath, "index.html", $html, "text/html")[2]
};

(:~
 : Fix links in the document by replacing relative links using ids with absolute links pointing to the static HTML.
 :
 : @param $nodes The nodes to process
 : @param $links A map of target elements indexed by their id attribute
 :)
declare %private function static:fix-links($nodes as node()*, $links as map(*)) {
    for $node in $nodes
    return
        typeswitch ($node)
            case document-node() return
                document {
                    static:fix-links($node/node(), $links)
                }
            case element(a) | element(xhtml:a) return
                if (starts-with($node/@href, "?id=")) then
                    let $resolved := $links(substring-after($node/@href, "?id="))
                    return
                        element { node-name($node) } {
                            $node/@* except $node/@href,
                            attribute href { $resolved },
                            $node/node()
                        }
                else
                    element { node-name($node) } {
                        $node/@*,
                        static:fix-links($node/node(), $links)
                    }
            case element(pb-link) | element(xhtml:pb-link) return
                let $target := 
                    if ($node/@node-id) then
                        $links("exist-" || $node/@node-id)
                    else if ($node/@xml-id) then
                        $links($node/@xml-id)
                    else
                        ()
                return
                    <a href="{$target}">
                    { $node/node() }
                    </a>
            case element() return
                element { node-name($node) } {
                    $node/@*,
                    static:fix-links($node/node(), $links)
                }
            default return
                $node
};

(:~
 : Fix links in the document by replacing relative links using ids with absolute links pointing to the static HTML.
 :)
declare function static:fix-links($context as map(*)) {
    util:log("INFO", ("<static> Fixing links ...")),
    let $base := path:resolve-path($context?target, "")
    let $targets :=
        map:merge(
            for $node in collection($context?target)/html//@id
            return
                map:entry($node, $context?context-path || "/" || document-uri(root($node)) => substring-after($base || "/"))
        , map { "duplicates": "use-last" })
    for $doc in collection($context?target)
    let $modified := static:fix-links($doc, $targets)
    return
        xmldb:store(util:collection-name($doc), util:document-name($doc), $modified)[2]
};

declare function static:prepare($jsonConfig as map(*)) {
    let $staticTarget := 
        if ($jsonConfig?static?target) then
            $jsonConfig?static?target
        else
            path:resolve-path($jsonConfig?pkg?abbrev, "output")
    let $pkgTarget := path:get-package-target($jsonConfig?id)
    let $baseUri := 
        request:get-scheme() || "://" || request:get-server-name() || ":" || 
        request:get-server-port() ||
        request:get-context-path() || "/apps/" ||
        substring-after($pkgTarget, repo:get-root())
    let $context :=
        map:merge((
            $jsonConfig,
            map {
                "isStatic": true(),
                "source": $pkgTarget,
                "base-uri": $baseUri,
                "force-overwrite": true(),
                "context-path": request:get-context-path() || "/apps/" || $staticTarget,
                "path-prefix": $jsonConfig?static?path-prefix,
                "target": repo:get-root() || "/" || $staticTarget,
                "languages": json-doc($pkgTarget || "/resources/i18n/languages.json"),
                "templating": map:merge((
                    $jsonConfig?templating,
                    map:entry("use", $jsonConfig?static?templating?use)
                ), map { "duplicates": "use-last" }),
                "defaults": map:merge((
                    $jsonConfig?defaults,
                    map:entry("browse", "")
                ), map { "duplicates": "use-last" })
            }
        ), map { "duplicates": "use-last" })
    let $_ := (
        if (xmldb:collection-available($context?target)) then path:rmcol($context, $context?target) else (),
        path:mkcol($context, $context?target)
    )
    return
        $context
};

declare %private function static:generate-collections-from-config($context as map(*)) {
    map:for-each($context?static?collections, function($collection, $config) {
        let $pathPrefix := head(($config?path-prefix, "documents"))
        let $link := path:resolve-path(($context?context-path, $collection), $pathPrefix)
        let $docsAll := 
            if ($collection = "") then
                static:load($context?base-uri || "/api/documents?link=" || $link)
            else
                static:load($context?base-uri || "/api/documents/" || $collection || "?link=" || $link)
        let $docs :=
            if (map:contains($config, "include") and $config?include instance of array(*)) then
                array:filter($docsAll, function($doc) {
                    $doc?path = $config?include
                })
            else
                $docsAll
        let $_ := util:log("INFO", ("<static> Processing " || count($docs?*) || " documents in collection ", $collection))
        return (
            (: Create search index :)
            static:index($context, $docs?*, $config),

            static:split($context, $docs?*, 10, $config?template, function($context as map(*), $page as xs:int) {
                path:resolve-path($collection, $page)
            }),
            for $doc in $docs?*
            let $toc := 
                if ($config?paginate?toc) then
                    static:load($context?base-uri || "/api/document/" || encode-for-uri($doc?path) || "/contents")
                else
                    ()
            let $docContext := map:merge((
                $context,
                map {
                    "table-of-contents": $toc
                }
            ), map { "duplicates": "use-last" })
            let $docName := path:basename($doc?path)
            return (
                static:paginate(
                    $docContext,
                    array {
                        for $part in $config?paginate?parts?*
                        return
                            map:merge(($part, map:entry("path", $doc?path)), map { "duplicates": "use-last" })
                    },
                    $config?paginate?template,
                    function($context as map(*), $n as xs:int) {
                        path:resolve-path(($pathPrefix, $collection, $docName), $n)
                    }
                ),
                static:fetch($context, $config, $doc)
            )
        )
    })
};

(:~
 : Generate a static version using information from the `static` section of `config.json`.
 :)
declare function static:generate-from-config($context as map(*)) {
    static:generate-collections-from-config($context),
    cpy:copy-collection(
        map:merge(($context, map { "template-suffix": "\.tps", "ignoreImports": false() }), map { "duplicates": "use-last" }), 
        "static", 
        ""
    ),
    cpy:copy-collection($context, "resources/scripts", "resources/scripts"),
    cpy:copy-collection($context, "resources/css", "resources/css"),
    cpy:copy-collection($context, "resources/images", "resources/images"),
    cpy:copy-collection($context, "resources/fonts", "resources/fonts"),
    cpy:copy-collection($context, "resources/i18n", "resources/i18n"),
    static:copy($context),
    path:mkcol($context, "transform"),
    for $odd in $context?odds?*
    let $css := "transform/" || replace($odd, "\.odd$", "") || ".css"
    where exists(util:binary-doc-available(path:resolve-path($context?source, $css)))
    return
        cpy:copy-resource($context, $css, $css),
    static:fix-links($context),
    if (map:contains($context?static, "redirect")) then
        map:for-each($context?static?redirect, function($source, $target) {
            static:redirect($context, $source, $target)
        })
    else
        ()
};

declare function static:copy($context as map(*)) {
    for $operation in $context?static?copy?*
    return
        cpy:copy-collection($context, $operation?from, $operation?to, $operation?filter)
};

declare function static:fetch($context as map(*), $collectionConfig as map(*), $doc as map(*)) {
    for $fetch in $collectionConfig?fetch?*
    let $url := static:expand-parameter($fetch?url, map:merge(($context, map:entry("doc", $doc)), map { "duplicates": "use-last" }))
    let $target := static:expand-parameter($fetch?target, map:merge(($context, map:entry("doc", $doc)), map { "duplicates": "use-last" }))
    let $log := util:log("INFO", ("<static> Fetching ", $url, " to ", $target))
    return
        static:load($context, $url, $target)
};

declare function static:expand-parameter($parameter as xs:string, $context as map(*)) {
    tmpl:process($parameter, $context,
        map {
            "plainText": true(),
            "resolver": cpy:resource-as-string($context, ?)
        }
    )
};