xquery version "3.1";

module namespace dts="http://teipublisher.com/api/dts";

import module namespace config="http://www.tei-c.org/tei-simple/config" at "config.xqm";
import module namespace dts-config="http://teipublisher.com/api/dts/config" at "dts-config.xql";
import module namespace pm-config="http://www.tei-c.org/tei-simple/pm-config" at "pm-config.xql";
import module namespace query="http://www.tei-c.org/tei-simple/query" at "query.xql";
import module namespace tpu="http://www.tei-c.org/tei-publisher/util" at "lib/util.xql";
import module namespace http="http://expath.org/ns/http-client" at "java:org.exist.xquery.modules.httpclient.HTTPClientModule";
import module namespace nav="http://www.tei-c.org/tei-simple/navigation" at "navigation.xql";
import module namespace router="http://e-editiones.org/roaster";
import module namespace errors="http://e-editiones.org/roaster/errors";

declare namespace tei="http://www.tei-c.org/ns/1.0";

declare %private function dts:server-base() as xs:string {
    let $scheme := request:get-scheme()
    let $host := request:get-server-name()
    let $port := request:get-server-port()
    let $default-port := if ($scheme = "https") then 443 else 80
    return
        if ($port = $default-port) then
            $scheme || "://" || $host
        else
            $scheme || "://" || $host || ":" || $port
};

declare %private function dts:base-path() {
    let $appLink := substring-after($config:app-root, repo:get-root())
    let $path := string-join((request:get-context-path(), request:get-attribute("$exist:prefix"), $appLink, "api", "dts"), "/")
    return
        dts:server-base() || replace($path, "/+", "/")
};

(:~ Base path for a given collection (app) - used when listing DTS servers. :)
declare %private function dts:base-path-for-collection($collection as xs:string) {
    let $path := string-join((request:get-context-path(), request:get-attribute("$exist:prefix"), $collection, "api", "dts"), "/")
    return dts:server-base() || replace($path, "/+", "/")
};

(:~ Load JSON from the repo; returns empty map if not available. :)
declare %private function dts:load-json($path as xs:string) as map(*) {
    if (util:binary-doc-available($path)) then json-doc($path) else map { }
};

(:~
 : List DTS-enabled servers (applications that extend the DTS profile).
 : @return array of map { entry, title, description }
 :)
declare function dts:servers($request as map(*)) as array(*) {
    array {
        for $collection in xmldb:get-child-collections(repo:get-root())
        let $config := dts:load-json(repo:get-root() || "/" || $collection || "/config.json")
        where (array:flatten(array { $config?extends }) = "dts")
        return
            map {
                "entry": dts:base-path-for-collection($collection),
                "title": $config?label,
                "description": $config?description
            }
    }
};

(:~ 
 : DTS Entry Endpoint
 : @see https://dtsapi.org/specifications/versions/v1.0/#entry-endpoint
 : @param request The request map
 : @return the base path for the 3 endpoints: collection, navigation and document
 :)
declare function dts:entry($request as map(*)) {
    let $base := dts:base-path()
    return
        map {
            "@context": "https://dtsapi.org/context/v1.0.json",
            "@type": "EntryPoint",
            "@id": $base,
            "dtsVersion": "1.0",
            "collection": $base || "/collection/{?id,page,nav}",
            "navigation": $base || "/navigation/{?resource,ref,start,end,down,tree,page}",
            "document": $base || "/document/{?resource,ref,start,end,tree,mediaType}"
        }
};

(:~ 
 : DTS Collection Endpoint
 : @see https://dtsapi.org/specifications/versions/v1.0/#collection-endpoint
 : @param request The request map
 : @return the collection information for the given id
 :)
declare function dts:collection($request as map(*)) {
    let $id := $request?parameters?id
    let $nav-parents := string(head(($request?parameters?nav, ""))) = "parents"
    (: Always resolve the queried collection/resource itself — never swap in the parent. :)
    let $collectionInfo :=
        if ($id) then
            dts:collection-by-id($dts-config:members, $id, (), false())
        else
            $dts-config:members
    return
        if (exists($collectionInfo)) then
            let $pageSize := xs:int(($request?parameters?per-page, $dts-config:page-size)[1])
            let $parentInfo :=
                if ($id) then
                    dts:collection-by-id($dts-config:members, $id, (), true())
                else
                    ()
            let $childMembers := dts:get-members($collectionInfo, $request?parameters?page, $pageSize)
            (: nav=parents: member lists parent Collection(s); otherwise child members. :)
            let $memberItems :=
                if ($nav-parents) then
                    dts:as-collection-member($parentInfo)
                else
                    $childMembers?items
            return map:merge((
                map {
                    "@context": "https://dtsapi.org/context/v1.0.json",
                    "@id": $collectionInfo?id,
                    "dtsVersion": "1.0",
                    "@type": "Collection",
                    "title": $collectionInfo?title,
                    "totalChildren": $childMembers?total,
                    "totalParents": count($parentInfo),
                    "collection": dts:base-path() || "/collection?id=" || encode-for-uri($collectionInfo?id) || "{&amp;page,nav}",
                    "member": array { $memberItems }
                },
                (if (exists($collectionInfo?dublinCore)) then map { "dublinCore": $collectionInfo?dublinCore } else ()),
                if ($nav-parents) then
                    ()
                else
                    dts:pagination-info($collectionInfo, $request?parameters?page, $childMembers?total)
            ))
        else if ($id and contains($id, "/")) then
            (: Resource ID: look up parent collection and return the Resource representation :)
            let $collId := substring-before($id, "/")
            let $resourceId := substring-after($id, "/")
            let $coll := dts:collection-by-id($dts-config:members, $collId, (), false())
            let $collPath := if (map:contains($coll, "path")) then $coll?path else $config:data-default
            let $doc := doc($collPath || "/" || $resourceId)//tei:text[ft:query(., "file:*", $query:QUERY_OPTIONS)]
            return
                if (empty($coll) or empty($doc)) then
                    error($errors:NOT_FOUND, "Resource not found: " || $id)
                else
                    let $config := tpu:parse-pi(root($doc), ())
                    return map:merge((
                        map {
                            "@context": "https://dtsapi.org/context/v1.0.json",
                            "@id": $id,
                            "dtsVersion": "1.0",
                            "@type": "Resource",
                            "totalParents": 1,
                            "totalChildren": 0,
                            "collection": dts:base-path() || "/collection?id=" || encode-for-uri($collId) || "{&amp;page,nav}",
                            "document": dts:base-path() || "/document?resource=" || encode-for-uri($id) || "{&amp;ref,start,end,tree,mediaType}",
                            "navigation": dts:base-path() || "/navigation?resource=" || encode-for-uri($id) || "{&amp;ref,start,end,down,tree,page}",
                            "mediaTypes": array {
                                "application/tei+xml",
                                "application/xml",
                                "text/html; charset=utf-8",
                                for $media in $config?media
                                return
                                    switch ($media)
                                        case "latex" return "application/pdf; media=latex"
                                        case "fo" return "application/pdf; media=fo"
                                        case "epub" return "application/epub+zip; media=epub"
                                        case "markdown" return "text/markdown"
                                        case "print" return "text/html; charset=utf-8; media=print"
                                        default return "text/html; charset=utf-8"
                            }
                        },
                        dts:citation-trees(root($doc), "pb-division"),
                        dts:metadata($doc),
                        if ($nav-parents) then
                            map { "member": array { dts:as-collection-member($coll) } }
                        else
                            ()
                    ))
        else
            error($errors:NOT_FOUND, "Collection not found: " || ($id, "(root)")[1])
};

(:~ Serialize a collection config map as a Collection member object (no nested member list). :)
declare %private function dts:as-collection-member($info as map(*)?) as map(*)* {
    if (empty($info)) then
        ()
    else
        let $childCount :=
            if (map:contains($info, "members")) then
                count($info?members?*)
            else if (map:contains($info, "path")) then
                count(collection($info?path)//tei:text[ft:query(., "file:*", $query:QUERY_OPTIONS)])
            else
                0
        return
            map:merge((
                map {
                    "@id": $info?id,
                    "title": $info?title,
                    "@type": "Collection",
                    "totalParents": if ($info?id = $dts-config:members?id) then 0 else 1,
                    "totalChildren": $childCount,
                    "collection": dts:base-path() || "/collection?id=" || encode-for-uri($info?id) || "{&amp;page,nav}"
                },
                (if (exists($info?dublinCore)) then map { "dublinCore": $info?dublinCore } else ())
            ))
};

declare %private function dts:pagination-info($collectionInfo as map(*), $page as xs:int, $count as xs:int) {
    if ($count > $dts-config:page-size) then
        map {
            "view":
                map:merge((
                    map {
                        "@type": "Pagination",
                        "@id": dts:base-path() || "/collection?id=" || $collectionInfo?id || "&amp;page=" || $page,
                        "first": dts:base-path() || "/collection?id=" || $collectionInfo?id || "&amp;page=1",
                        "last": dts:base-path() || "/collection?id=" || $collectionInfo?id || "&amp;page=" || ceiling($count div $dts-config:page-size)
                    },
                    if ($page > 1) then
                        map:entry("previous", dts:base-path() || "/collection?id=" || $collectionInfo?id || "&amp;page=" || ($page - 1))
                    else (),
                    if ($page < ceiling($count div $dts-config:page-size)) then
                        map:entry("next", dts:base-path() || "/collection?id=" || $collectionInfo?id || "&amp;page=" || ($page + 1))
                    else ()
                ))
        }
    else ()
};

declare %private function dts:collection-by-id($collectionInfo as map(*), $id as xs:string, $parentInfo as map(*)?, 
    $returnParent as xs:boolean?) {
    if ($collectionInfo?id = $id) then
        if ($returnParent) then $parentInfo else $collectionInfo
    else
        for $member in $collectionInfo?members?*
        return
            dts:collection-by-id($member, $id, $collectionInfo, $returnParent)
};

declare %private function dts:get-members($collectionInfo as map(*), $page as xs:int, $pageSize as xs:int) {
    if (map:contains($collectionInfo, "members")) then
        map {
            "total": count($collectionInfo?members?*),
            "items": 
                for $resource in $collectionInfo?members?*
                    return
                        map:merge((
                            map {
                                "@id": $resource?id,
                                "title": $resource?title,
                                "@type": "Collection",
                                "totalParents": 1,
                                "totalChildren": count($resource?members?*),
                                "collection": dts:base-path() || "/collection?id=" || $resource?id || "{&amp;page,nav}"
                            },
                            (if (exists($resource?dublinCore)) then map { "dublinCore": $resource?dublinCore } else ())
                        ))
        }
    else
        let $collectionPath :=
            if (map:contains($collectionInfo, "path")) then $collectionInfo?path else $config:data-default
        let $resources :=
            collection($collectionPath)//tei:text[ft:query(., "file:*", $query:QUERY_OPTIONS)]
        return
            map {
                "total": count($resources),
                "items": 
                    for $resource in subsequence($resources, ($page - 1) * $pageSize + 1, $pageSize)
                    let $id := util:document-name($resource)
                    let $config := tpu:parse-pi(root($resource), ())
                    return
                        map:merge((
                            map {
                                "@id": $collectionInfo?id || "/" || $id,
                                "title": $id,
                                "@type": "Resource",
                                "totalParents": 1,
                                "totalChildren": 0,
                                "collection": dts:base-path() || "/collection?id=" || encode-for-uri($collectionInfo?id) || "{&amp;page,nav}",
                                "document": dts:base-path() || "/document?resource=" || encode-for-uri($collectionInfo?id || "/" || $id) || "{&amp;ref,start,end,tree,mediaType}",
                                "navigation": dts:base-path() || "/navigation?resource=" || encode-for-uri($collectionInfo?id || "/" || $id) || "{&amp;ref,start,end,down,tree,page}",
                                "mediaTypes": array {
                                    "application/tei+xml",
                                    "application/xml",
                                    for $media in $config?media
                                    return
                                        switch ($media)
                                            case "latex" return "application/pdf; media=latex"
                                            case "fo" return "application/pdf; media=fo"
                                            case "epub" return "application/epub+zip; media=epub"
                                            case "markdown" return "text/markdown"
                                            case "print" return "text/html; charset=utf-8; media=print"
                                            default return "text/html; charset=utf-8"
                                }
                            },
                            dts:metadata($resource)
                        ))
            }
};

(:~ 
 : DTS Document Endpoint
 : @see https://dtsapi.org/specifications/versions/v1.0/#document-endpoint
 : @param request The request map
 : @return the document content for the given resource
 :)
declare function dts:document($request as map(*)) {
    let $resource := $request?parameters?resource
    return
        if (empty($resource) or $resource = "") then
            response:set-status-code(400)
        else if (($request?parameters?ref and ($request?parameters?start or $request?parameters?end)) or
                (exists($request?parameters?start) and empty($request?parameters?end)) or
                (exists($request?parameters?end) and empty($request?parameters?start))) then
            response:set-status-code(400)
        else
            let $tree := dts:tree-id($request?parameters?tree)
            let $tree-ok :=
                try {
                    dts:require-tree($tree),
                    true()
                } catch * {
                    false()
                }
            return
                if (not($tree-ok)) then
                    router:response(404, "text/plain", "Citation tree not found: " || $tree)
                else
                    let $collection := dts:collection-by-id($dts-config:members, substring-before($resource, "/"), (), false())
                    let $doc := doc($collection?path || "/" || substring-after($resource, "/"))
                    let $mediaType := $request?parameters?mediaType
                    let $parsedMediaType :=
                        for $part in tokenize(($mediaType, "application/xml")[1], ";")
                        return normalize-space($part)
                    let $primaryType := ($parsedMediaType[1], "application/xml")[1]
                    let $is-print := $parsedMediaType = "media=print"
                    return
                        if (empty($collection) or empty($doc)) then
                            router:response(404, "text/plain", "Resource not found")
                        else
                            let $xml := dts:resolve-fragment($doc, $request?parameters?ref, $request?parameters?start, $request?parameters?end)
                            return
                                if (empty($xml)) then
                                    router:response(404, "text/plain", "Fragment not found")
                                else
                                    let $collection-link := "<" || dts:base-path() || "/collection?id=" || encode-for-uri(substring-before($resource, "/")) || ">; rel=""collection"""
                                    let $doc-filename := (tokenize($resource, "/")[last()], "document.xml")[1]
                                    let $disposition-filename := if (matches($doc-filename, "\.(xml|tei)$", "i")) then $doc-filename else $doc-filename || ".xml"
                                    return
                                        (response:set-header("Link", $collection-link),
                                        response:set-header("Content-Disposition", "inline; filename=""" || $disposition-filename || """"),
                                        if ($xml instance of document-node()) then
                                            let $config := tpu:parse-pi($xml, ())
                                            let $output :=
                                                switch ($primaryType)
                                                    case "text/html" return
                                                        let $html :=
                                                            if ($is-print) then
                                                                $pm-config:print-transform($xml, map { "root": root($xml) }, $config?odd)
                                                            else
                                                                $pm-config:web-transform($xml, map { "root": root($xml), "webcomponents": 7 }, $config?odd)
                                                        return dts:postprocess-html($html, $config?odd)
                                                    case "application/epub+zip" return $pm-config:epub-transform($xml, map { "root": root($xml) }, $config?odd)
                                                    default return dts:check-pi(root($xml))
                                            return router:response(200, dts:response-content-type($primaryType), $output)
                                        else if (exists($xml)) then
                                            let $output :=
                                                switch ($primaryType)
                                                    case "text/html" return
                                                        let $config := tpu:parse-pi(root($xml[1]), ())
                                                        let $fragments :=
                                                            for $node in $xml
                                                            return $pm-config:web-transform($node, map { "root": root($node) }, $config?odd)
                                                        let $body :=
                                                            if (count($xml) > 1) then
                                                                <div xmlns="http://www.w3.org/1999/xhtml">{$fragments}</div>
                                                            else
                                                                $fragments
                                                        return
                                                            dts:postprocess-html(dts:wrap-html-fragment($body), $config?odd)
                                                    default return
                                                        document {
                                                            <TEI xmlns="http://www.tei-c.org/ns/1.0">
                                                                <dts:wrapper xmlns:dts="https://w3id.org/api/dts#">
                                                                    {$xml}
                                                                </dts:wrapper>
                                                            </TEI>
                                                        }
                                            return router:response(200, dts:response-content-type($primaryType), $output)
                                        else
                                            router:response(404, "text/plain", "Fragment not found"))
};

(:~
 : Media type passed to router:response. Keep HTML as bare "text/html": Roaster
 : chooses the serializer with ends-with($type, "/html"), so adding
 : "; charset=utf-8" would force method "text" and strip markup. Charset for
 : browsers is declared via <meta charset="utf-8"> (postprocess / fragment wrap).
 :)
declare %private function dts:response-content-type($primaryType as xs:string) as xs:string {
    switch ($primaryType)
        case "text/html" return "text/html"
        case "application/xml" return "application/tei+xml"
        case "" return "application/tei+xml"
        default return $primaryType
};

(:~
 : Wrap a bare HTML fragment in a minimal document with charset so browsers
 : decode UTF-8 correctly when Content-Type is only text/html (no charset).
 :)
declare %private function dts:wrap-html-fragment($nodes as node()*) as node()* {
    if (exists($nodes[self::html])) then
        $nodes
    else
        (: head/meta charset is injected by dts:postprocess-html :)
        <html>
            <head/>
            <body>{$nodes}</body>
        </html>
};

(:~ 
 : DTS Navigation Endpoint
 : @see https://dtsapi.org/specifications/versions/v1.0/#navigation-endpoint
 : @param request The request map
 : @return the navigation information for the given resource
 :)
declare function dts:navigation($request as map(*)) {
    let $resource := $request?parameters?resource
    (: Roaster may pass absent optional params as "" rather than the empty sequence :)
    let $raw-down := $request?parameters?down
    let $down-param :=
        if (empty($raw-down) or string($raw-down) = "") then () else $raw-down
    let $down := if (exists($down-param)) then xs:int($down-param) else ()
    let $raw-ref := $request?parameters?ref
    let $ref := if (empty($raw-ref) or string($raw-ref) = "") then () else string($raw-ref)
    let $raw-start := $request?parameters?start
    let $start := if (empty($raw-start) or string($raw-start) = "") then () else string($raw-start)
    let $raw-end := $request?parameters?end
    let $end := if (empty($raw-end) or string($raw-end) = "") then () else string($raw-end)
    let $tree := dts:tree-id($request?parameters?tree)
    return
        if (empty($resource) or $resource = "") then
            error($errors:BAD_REQUEST, "Missing required parameter: resource")
        else if ((exists($ref) and (exists($start) or exists($end))) or
                (exists($start) and empty($end)) or
                (exists($end) and empty($start))) then
            error($errors:BAD_REQUEST, "Invalid parameter combination: ref and start/end are mutually exclusive; start and end must be used together")
        (: Spec: resource alone, or down=0 without ref, is a bad request.
           down=0 with start/end (and no ref) is also invalid. :)
        else if (empty($ref) and (empty($down-param) or $down = 0) and empty($start) and empty($end)) then
            error($errors:BAD_REQUEST, "Navigation requires down (non-zero), ref, or start/end in addition to resource")
        else if (empty($ref) and exists($down-param) and $down = 0 and exists($start) and exists($end)) then
            error($errors:BAD_REQUEST, "Navigation with down=0 requires ref; down=0 with start/end is invalid")
        else
            let $_ := dts:require-tree($tree)
            let $collection := dts:collection-by-id($dts-config:members, substring-before($resource, "/"), (), false())
            let $text :=
                doc($collection?path || "/" || substring-after($resource, "/"))//tei:text[ft:query(., "file:*", $query:QUERY_OPTIONS)]
            return
                if (empty($collection) or empty($text)) then
                    error($errors:NOT_FOUND, "Resource not found: " || $resource)
                else
                    let $doc := root($text)
                    let $config := tpu:parse-pi($doc, ())
                    let $effective-down := if (exists($down)) then $down else 0
                    let $ref-unit := if (exists($ref)) then dts:ref-citable-unit($doc, $ref, $config?odd, $tree) else ()
                    return
                        if (exists($ref) and empty($ref-unit)) then
                            error($errors:NOT_FOUND, "ref not found: " || $ref)
                        else if ((exists($start) or exists($end)) and (
                                empty(dts:resolve-ref-node($doc, $start)) or
                                empty(dts:resolve-ref-node($doc, $end)))) then
                            error($errors:NOT_FOUND, "start/end not found: " || string-join(($start, $end), " .. "))
                        else
                            let $member :=
                                if ($tree = "pb-page") then
                                    if (exists($ref)) then
                                        dts:navigation-by-ref-pages($doc, $config?odd, $ref, $down-param, $effective-down)
                                    else if (exists($start) and exists($end)) then
                                        array { dts:navigation-range-pages($doc, $config?odd, $start, $end, $effective-down) }
                                    else
                                        array { dts:navigation-members-pages($doc, $config?odd, $effective-down) }
                                else if (exists($ref)) then
                                    dts:navigation-by-ref-odd($doc, $config?odd, $ref, $down-param, $effective-down)
                                else if (exists($start) and exists($end)) then
                                    array { dts:navigation-range-odd($doc, $config?odd, $start, $end, $effective-down) }
                                else
                                    array { dts:navigation-members-odd($doc, $config?odd, $effective-down) }
                            let $resourceId := $collection?id || "/" || util:document-name($text)
                            return
                                router:response(200, "application/ld+json",
                                    map:merge((
                                        map {
                                            "@context": "https://dtsapi.org/context/v1.0.json",
                                            "dtsVersion": "1.0",
                                            "@type": "Navigation",
                                            "@id": dts:base-path() || "/navigation?resource=" || encode-for-uri($resource)
                                                || (if (exists($ref)) then "&amp;ref=" || encode-for-uri($ref) else "")
                                                || (if (exists($start)) then "&amp;start=" || encode-for-uri($start) else "")
                                                || (if (exists($end)) then "&amp;end=" || encode-for-uri($end) else "")
                                                || (if (exists($down-param)) then "&amp;down=" || $down else "")
                                                || (if ($tree != "pb-division") then "&amp;tree=" || encode-for-uri($tree) else ""),
                                            "resource":
                                                map:merge((
                                                    map {
                                                        "@id": $resourceId,
                                                        "title": util:document-name($text),
                                                        "@type": "Resource",
                                                        "totalParents": 1,
                                                        "totalChildren": 0,
                                                        "collection": dts:base-path() || "/collection?id=" || encode-for-uri($collection?id) || "{&amp;page,nav}",
                                                        "navigation": dts:base-path() || "/navigation?resource=" || encode-for-uri($resourceId) || "{&amp;ref,start,end,down,tree,page}",
                                                        "document": dts:base-path() || "/document?resource=" || encode-for-uri($resourceId) || "{&amp;ref,start,end,tree,mediaType}"
                                                    },
                                                    dts:citation-trees($doc, $tree),
                                                    dts:metadata($text)
                                                )),
                                            "member": $member
                                        },
                                        map:merge((
                                            (if (exists($ref)) then map { "ref": $ref-unit } else ()),
                                            (if (exists($start)) then map { "start": dts:ref-citable-unit($doc, $start, $config?odd, $tree) } else ()),
                                            (if (exists($end)) then map { "end": dts:ref-citable-unit($doc, $end, $config?odd, $tree) } else ())
                                        ))
                                    ))
                                )
};

(:~
 : Build a CitableUnit for $ref within $tree only — avoids computing other citation trees.
 :)
declare %private function dts:ref-citable-unit(
    $doc as document-node(),
    $ref as xs:string,
    $odd as xs:string,
    $tree as xs:string
) as map(*)? {
    let $node := dts:resolve-ref-node($doc, $ref)
    return
        if (empty($node)) then ()
        else
            let $roots :=
                if ($tree = "pb-page") then
                    dts:page-tree-roots($doc)
                else
                    dts:cite-structure-roots(dts:cite-odd($doc))
            let $cs := dts:find-cite-structure($roots, $ref)
            return
                if (exists($cs)) then
                    let $level := max((1, count($cs/ancestor::citeStructure) + 1))
                    let $parent := $cs/parent::citeStructure/@identifier/string()
                    let $identifier := string($cs/@identifier)
                    return
                        map:merge((
                            map {
                                "identifier": $identifier,
                                "@type": "CitableUnit",
                                "level": $level,
                                "citeType": string(($cs/@citeType, "Division")[1]),
                                "dublinCore": map {
                                    "title":
                                        dts:heading(
                                            head(($node/tei:head, $node/@n, $node/@facs)),
                                            $odd
                                        )
                                }
                            },
                            (if (exists($parent) and $parent != "") then map { "parent": $parent } else ())
                        ))
                else if ($tree = "pb-page" and $node instance of element(tei:pb)) then
                    map {
                        "identifier": dts:get-identifier($node),
                        "@type": "CitableUnit",
                        "level": 1,
                        "citeType": "page",
                        "dublinCore": map { "title": dts:heading(head(($node/@n, $node/@facs)), $odd) }
                    }
                else if ($tree != "pb-page") then
                    map {
                        "identifier": dts:get-identifier($node),
                        "@type": "CitableUnit",
                        "level": count($node/ancestor::tei:div) + 1,
                        "parent": dts:get-identifier($node/parent::tei:div),
                        "citeType": "Division",
                        "dublinCore": map { "title": dts:heading(head(($node/tei:head, $node/@n)), $odd) }
                    }
                else
                    ()
};

declare %private function dts:resolve-ref-node($doc as document-node(), $ref as xs:string) as element()? {
    (: head(): documents may contain duplicate xml:id values; id() then returns a
       sequence and `instance of element()` would fail. :)
    let $by-id := head(id($ref, $doc)[self::element()])
    return
        if (exists($by-id)) then
            $by-id
        else if (starts-with($ref, "exist:")) then
            let $by-node-id := util:node-by-id($doc, substring-after($ref, "exist:"))
            return
                if ($by-node-id instance of element()) then $by-node-id else ()
        else
            ()
};

declare %private function dts:metadata($doc as element()) {
    map {
        "title": ft:field($doc, "title"),
        "dublinCore":
            map {
                "creator": ft:field($doc, "author"),
                "date": ft:field($doc, "date"),
                "language": ft:field($doc, "language")
            }
    }
};

(:~ Absolute URL of the app root, e.g. http://localhost:8080/exist/apps/dts-demo :)
declare %private function dts:app-base() as xs:string {
    replace(dts:base-path(), "/api/dts/?$", "")
};

(:~ Make a URL taken from transformed HTML absolute, relative to the app root. :)
declare %private function dts:absolute-url($url as xs:string) as xs:string {
    if (matches($url, "^([a-z][a-z0-9+.-]*:|/|#)", "i")) then
        $url
    else
        dts:app-base() || "/" || $url
};

(:~
 : Stylesheets that make HTML output look like the text in the app's reading view:
 : the fonts, the bundle the app loads into pb-view (palette, Pico, jinks variables and
 : component rules), and the ODD's own CSS. URLs are absolute, so the HTML renders the same
 : wherever it is shown. The body takes the rules the theme applies to pb-view.
 :)
declare %private function dts:page-styles($odd as xs:string?) as element()* {
    let $base := dts:app-base()
    return (
        <link rel="stylesheet" type="text/css" href="{$base}/resources/fonts/font.css"/>,
        <link rel="stylesheet" type="text/css" href="{$base}/resources/css/components.css"/>,
        if ($odd) then
            <link rel="stylesheet" type="text/css"
                href="{$base}/transform/{replace($odd, "^.*?/?([^/]+)\.odd$", "$1")}.css"/>
        else
            (),
        <style type="text/css">
        body {{
            margin: 0 auto;
            padding: 1rem 1.5rem 2rem;
            max-width: var(--pb-view-max-width, 70ch);
            font-family: var(--jinks-content-font-family);
            font-size: var(--jinks-content-font-size);
            line-height: var(--jinks-content-line-height);
            color: var(--jinks-color-primary, var(--pico-color));
            background-color: var(--pico-background-color);
        }}
        </style>
    )
};

(:~ Links to the ODD stylesheet written by the transformation; replaced by dts:page-styles. :)
declare %private function dts:is-odd-stylesheet($node as node()) as xs:boolean {
    $node instance of element(link)
    and lower-case($node/@rel) = "stylesheet"
    and matches($node/@href, "(^|/)transform/[^/]+\.css$")
};

declare %private function dts:webcomponents() {
    <style rel="stylesheet" type="text/css">
    a[rel=footnote] {{
        font-size: var(--jinks-footnote-font-size, var(--jinks-content-font-size, 75%));
        font-family: var(--jinks-footnote-font-family, var(--jinks-content-font-family));
        vertical-align: super;
        text-decoration: none;
        padding: var(--jinks-footnote-padding);
    }}
    .footnote .fn-number {{
        float: left;
        font-size: var(--jinks-footnote-font-size, var(--jinks-content-font-size, 75%));
    }}
    </style>,
    <script defer="defer" src="https://cdn.jsdelivr.net/npm/web-components-loader/lib/index.min.js"></script>,
    switch ($config:webcomponents)
        case "dev" return
            <script type="module" src="{$config:webcomponents-cdn}/src/pb-components-bundle.js"></script>
        case "local" return
            <script type="module" src="{dts:app-base()}/resources/scripts/pb-components-bundle.js"></script>
        default return
            <script type="module" src="{$config:webcomponents-cdn}@{$config:webcomponents}/dist/pb-components-bundle.js"></script>
};

declare %private function dts:postprocess-html($nodes as node()*, $odd as xs:string?) as node()* {
    for $node in $nodes
    return
        typeswitch($node)
            case element(html) return
                element { node-name($node) } {
                    $node/@*,
                    if (empty($node/head)) then
                        <head>
                            <meta charset="utf-8"/>
                            { dts:page-styles($odd), dts:webcomponents() }
                        </head>
                    else
                        (),
                    dts:postprocess-html($node/node(), $odd)
                }
            case element(head) return
                element { node-name($node) } {
                    $node/@*,
                    <meta charset="utf-8"/>,
                    dts:postprocess-html($node/node()[not(dts:is-odd-stylesheet(.) or self::meta[@charset])], $odd),
                    dts:page-styles($odd),
                    dts:webcomponents()
                }
            case element(body) return
                let $footnotes :=
                    for $fn in $node//*[@class = "footnote"]
                    return
                        element { node-name($fn) } {
                            $fn/@*,
                            dts:postprocess-html($fn/node(), $odd)
                        }
                return
                    element { node-name($node) } {
                        $node/@*,
                        dts:postprocess-html($node/node(), $odd),
                        nav:output-footnotes($footnotes)
                    }
            case element(link) return
                element { node-name($node) } {
                    $node/@* except $node/@href,
                    if ($node/@href) then attribute href { dts:absolute-url($node/@href) } else ()
                }
            case element() return
                if ($node/@class = "footnote") then
                    ()
                else
                    element { node-name($node) } {
                        $node/@*,
                        dts:postprocess-html($node/node(), $odd)
                    }
            default return
                $node
};

declare %private function dts:check-pi($doc as document-node()) {
    let $pi := $doc/processing-instruction("teipublisher")
    return
        if ($pi) then
            $doc
        else
            let $config := config:default-config(document-uri($doc))
            return
                document {
                    processing-instruction teipublisher {
                        ``[odd="`{$config?odd}`" view="`{$config?view}`" template="`{$config?template}`"]``
                    },
                    $doc/node()
                }
};

declare %private function dts:store-temp($data as node()*, $name as xs:string) {
    let $tempCol :=
        if (xmldb:collection-available($config:data-root || "/dts")) then
            $config:data-root || "/dts"
        else
            xmldb:create-collection($config:data-root, "dts")
    return
        xmldb:store($tempCol, $name, $data, "application/xml")
};

declare %private function dts:store($data as node()*, $name as xs:string) {
    xmldb:store($dts-config:import-collection, $name, $data, "application/xml")
};

declare %private function dts:clear-temp() {
    let $docs := collection($config:data-root || "/dts")
    let $until := current-dateTime() - xs:dayTimeDuration("P1D")
    for $outdated in xmldb:find-last-modified-until($docs, $until)
    return
        xmldb:remove(util:collection-name($outdated), util:document-name($outdated))
};

declare function dts:import($request as map(*)) {
    dts:clear-temp(),
    let $options := <http:request method="GET" href="{$request?parameters?uri}"/>
    let $response := http:send-request($options)
    return
        if ($response[1]/@status = "200") then (
            let $stored :=
                if ($request?parameters?temp) then
                    dts:store-temp(tail($response), util:hash($request?parameters?uri, "md5") || ".xml")
                else
                    dts:store(tail($response), util:hash($request?parameters?uri, "md5") || ".xml")
            return
                router:response(201, "application/json",
                    map {
                        "path": substring-after($stored, $config:data-root || "/")
                    }
                )
        )
        else
            response:set-status-code($response[1]/@status)
};

(:~ True if features.dts.tree includes pb-page. :)
declare %private function dts:page-tree-enabled() as xs:boolean {
    $dts-config:trees = "pb-page"
};

(:~ Normalize DTS tree param: empty → pb-division. :)
declare %private function dts:tree-id($raw as item()?) as xs:string {
    let $s := normalize-space(string(($raw, "")[1]))
    return
        if ($s = "") then "pb-division" else $s
};

(:~ Validate tree id against configured features.dts.tree; error on unknown / disabled pb-page. :)
declare %private function dts:require-tree($tree as xs:string) as empty-sequence() {
    if ($tree = "pb-division") then
        ()
    else if ($tree = "pb-page") then
        if (dts:page-tree-enabled()) then ()
        else error($errors:NOT_FOUND, "Citation tree not available: pb-page")
    else
        error($errors:NOT_FOUND, "Unknown citation tree: " || $tree)
};

(:~
 : citationTrees for configured ids. Only $active gets a full citeStructure;
 : other trees are advertised as stubs so clients can fetch them on demand.
 :)
declare %private function dts:citation-trees($doc as document-node(), $active as xs:string) as map(*) {
    let $active-tree := dts:tree-id($active)
    return
        map {
            "citationTrees": array {
                for $id in $dts-config:trees
                return
                    if ($id = $active-tree) then
                        dts:citation-tree-full($doc, $id)
                    else
                        map {
                            "@type": "CitationTree",
                            "identifier": $id,
                            "citeStructure": array { }
                        }
            }
        }
};

declare %private function dts:citation-tree-full($doc as document-node(), $id as xs:string) as map(*) {
    switch ($id)
        case "pb-page" return
            map {
                "@type": "CitationTree",
                "identifier": "pb-page",
                "citeStructure": array { dts:cite-structure-from-odd(dts:page-tree-roots($doc)) }
            }
        default return
            map {
                "@type": "CitationTree",
                "identifier": "pb-division",
                "citeStructure": array { dts:cite-structure-from-odd(dts:cite-odd($doc)) }
            }
};

(:~ Request-scoped cache key for a document URI. :)
declare %private function dts:doc-cache-key($prefix as xs:string, $doc as document-node()) as xs:string {
    $prefix || document-uri($doc)
};

(:~
 : Return a previously computed value for this HTTP request, or compute and store it.
 : Outside a request context the producer always runs (no cache).
 :)
declare %private function dts:with-request-cache($key as xs:string, $produce as function() as item()*) as item()* {
    if (request:exists()) then
        let $cached := request:get-attribute($key)
        return
            if (exists($cached)) then
                $cached
            else
                let $value := $produce()
                let $_ := request:set-attribute($key, $value)
                return
                    $value
    else
        $produce()
};

(:~ Run dts.odd (mode dts-cite) over document entry points ($content = tei:text). :)
declare %private function dts:cite-odd($doc as document-node()) as node()* {
    dts:with-request-cache(
        dts:doc-cache-key("dts:cite-odd:", $doc),
        function() {
            let $content := $doc//tei:text
            for $node in $content
            return
                $pm-config:web-transform($node, map { "root": $doc, "mode": "dts-cite" }, "dts.odd")
        }
    )
};

(:~ Run dts.odd (mode dts-cite-pages) → nested page citeStructure tree (pb → p|lb|l). :)
declare %private function dts:cite-odd-pages($doc as document-node()) as node()* {
    dts:with-request-cache(
        dts:doc-cache-key("dts:cite-odd-pages:", $doc),
        function() {
            let $content := $doc//tei:text
            for $node in $content
            return
                $pm-config:web-transform($node, map { "root": $doc, "mode": "dts-cite-pages" }, "dts.odd")
        }
    )
};

(:~
 : Top-level page citeStructure nodes from dts-cite-pages.
 : Prefer direct children of the <pages> wrapper so nested paragraph/line/verse
 : remain under each page rather than being flattened.
 :)
declare %private function dts:page-tree-roots($doc as document-node()) as element(citeStructure)* {
    dts:with-request-cache(
        dts:doc-cache-key("dts:page-tree-roots:", $doc),
        function() {
            let $transformed := dts:cite-odd-pages($doc)
            let $pages-wrap := $transformed/descendant-or-self::pages[1]
            return
                if (exists($pages-wrap)) then
                    $pages-wrap/citeStructure
                else
                    dts:cite-structure-roots($transformed)
        }
    )
};

(:~ Root citeStructure element(s) from an ODD transform result. :)
declare %private function dts:cite-structure-roots($transformed as node()*) as element(citeStructure)* {
    for $node in $transformed
    return
        typeswitch ($node)
            case element(citeStructure) return $node
            case element() return $node/descendant-or-self::citeStructure[1]
            default return ()
};

(:~ Convert dts.odd citeStructure output into DTS CiteStructure maps. :)
declare %private function dts:cite-structure-from-odd($nodes as node()*) {
    for $cs in dts:cite-structure-roots($nodes)
    let $children := $cs/citeStructure
    return
        map:merge((
            map {
                "@type": "CiteStructure",
                "citeType": string(($cs/@citeType, "Division")[1])
            },
            (if (exists($children)) then
                map { "citeStructure": array { dts:cite-structure-from-odd($children) } }
            else ())
        ))
};

(:~
 : Navigation members from dts.odd. Skips the document-level text citeStructure so
 : front/body/back appear as level-1 units (with nested divs below).
 :)
declare %private function dts:navigation-members-odd($doc as document-node(), $odd as xs:string, $down as xs:int) {
    let $roots := dts:cite-structure-roots(dts:cite-odd($doc))
    let $sections := $roots/citeStructure
    return
        dts:citable-units-from-odd($sections, $doc, $odd, $down, 1, ())
};

(:~ Nested page-tree members from dts-cite-pages (pb with optional p/lb/l children). :)
declare %private function dts:navigation-members-pages($doc as document-node(), $odd as xs:string, $down as xs:int) {
    let $roots := dts:page-tree-roots($doc)
    return
        dts:citable-units-from-odd($roots, $doc, $odd, $down, 1, ())
};

declare %private function dts:navigation-by-ref-pages(
    $doc as document-node(),
    $odd as xs:string,
    $ref as xs:string,
    $down-param as xs:anyAtomicType?,
    $down as xs:int
) as array(*) {
    let $roots := dts:page-tree-roots($doc)
    let $cs := dts:find-cite-structure($roots, $ref)
    return
        if (empty($cs)) then array { }
        else if (empty($down-param)) then array { }
        else if ($down = 0) then
            let $parent := $cs/parent::citeStructure
            let $siblings := if (exists($parent)) then $parent/citeStructure else $roots
            let $level := max((1, count($siblings[1]/ancestor::citeStructure) + 1))
            let $parent-id := if (exists($parent)) then string($parent/@identifier) else ()
            return
                array {
                    dts:citable-units-from-odd($siblings, $doc, $odd, 1, $level, $parent-id)
                }
        else
            let $member-level := max((1, count($cs/ancestor::citeStructure) + 1))
            let $parent-id :=
                if (exists($cs/parent::citeStructure)) then string($cs/parent::citeStructure/@identifier) else ()
            return
                array {
                    dts:citable-units-from-odd($cs, $doc, $odd, dts:depth-limit($down, $member-level), $member-level, $parent-id)
                }
};

declare %private function dts:navigation-range-pages(
    $doc as document-node(),
    $odd as xs:string,
    $start as xs:string,
    $end as xs:string,
    $down as xs:int
) {
    let $roots := dts:page-tree-roots($doc)
    let $start-cs := dts:find-cite-structure($roots, $start)
    let $end-cs := dts:find-cite-structure($roots, $end)
    return
        if (empty($start-cs) or empty($end-cs)) then ()
        else
            let $parent := $start-cs/parent::citeStructure
            let $range :=
                if (exists($parent)) then
                    $parent/citeStructure[. is $start-cs or (. >> $start-cs and not(. >> $end-cs))]
                else
                    $roots[. is $start-cs or (. >> $start-cs and not(. >> $end-cs))]
            let $level := max((1, count($start-cs/ancestor::citeStructure) + 1))
            let $parent-id := if (exists($parent)) then string($parent/@identifier) else ()
            for $cs in $range
            return
                dts:citable-units-from-odd($cs, $doc, $odd, dts:depth-limit($down, $level), $level, $parent-id)
};

(:~
 : citable-units-from-odd stops at an absolute level, but down counts levels below
 : the ref or range: convert one into the other. A negative down means no limit.
 :)
declare %private function dts:depth-limit($down as xs:int, $level as xs:int) as xs:int {
    if ($down < 0) then $down else $level + $down
};

(:~ Flatten dts.odd citeStructure output into CitableUnit maps, honouring $down depth. :)
declare %private function dts:citable-units-from-odd(
    $nodes as element(citeStructure)*,
    $doc as document-node(),
    $odd as xs:string,
    $down as xs:int,
    $level as xs:int,
    $parent as xs:string?
) {
    for $cs in $nodes
    let $identifier := string($cs/@identifier)
    let $tei-node := if ($identifier) then dts:resolve-ref-node($doc, $identifier) else ()
    return (
        map:merge((
            map {
                "@type": "CitableUnit",
                "citeType": string(($cs/@citeType, "Division")[1]),
                "level": $level,
                "identifier": $identifier,
                "dublinCore": map {
                    "title":
                        if (exists($tei-node)) then
                            dts:heading(head(($tei-node/tei:head, $tei-node/@n, $tei-node/@facs)), $odd)
                        else
                            ()
                }
            },
            (if (exists($parent) and $parent != "") then map { "parent": $parent } else ())
        )),
        if ($down < 0 or $level < $down) then
            dts:citable-units-from-odd($cs/citeStructure, $doc, $odd, $down, $level + 1, $identifier)
        else
            ()
    )
};

(:~ Find a citeStructure by identifier within ODD output. :)
declare %private function dts:find-cite-structure($roots as element(citeStructure)*, $identifier as xs:string) as element(citeStructure)? {
    head(($roots[@identifier = $identifier], $roots//citeStructure[@identifier = $identifier]))
};

declare %private function dts:navigation-by-ref-odd(
    $doc as document-node(),
    $odd as xs:string,
    $ref as xs:string,
    $down-param as xs:anyAtomicType?,
    $down as xs:int
) as array(*) {
    let $roots := dts:cite-structure-roots(dts:cite-odd($doc))
    let $cs := dts:find-cite-structure($roots, $ref)
    return
        if (empty($cs)) then array { }
        else if (empty($down-param)) then array { }
        else if ($down = 0) then
            let $parent := $cs/parent::citeStructure
            let $siblings := if (exists($parent)) then $parent/citeStructure else $cs
            let $level := max((1, count($siblings[1]/ancestor::citeStructure)))
            let $parent-id :=
                if (exists($parent/parent::citeStructure)) then string($parent/@identifier) else ()
            return
                array {
                    dts:citable-units-from-odd($siblings, $doc, $odd, 1, $level, $parent-id)
                }
        else
            let $member-level := max((1, count($cs/ancestor::citeStructure)))
            let $parent-id :=
                if (exists($cs/parent::citeStructure/parent::citeStructure)) then
                    string($cs/parent::citeStructure/@identifier)
                else
                    ()
            return
                array {
                    dts:citable-units-from-odd($cs, $doc, $odd, dts:depth-limit($down, $member-level), $member-level, $parent-id)
                }
};

declare %private function dts:navigation-range-odd(
    $doc as document-node(),
    $odd as xs:string,
    $start as xs:string,
    $end as xs:string,
    $down as xs:int
) {
    let $roots := dts:cite-structure-roots(dts:cite-odd($doc))
    let $start-cs := dts:find-cite-structure($roots, $start)
    let $end-cs := dts:find-cite-structure($roots, $end)
    return
        if (empty($start-cs) or empty($end-cs)) then ()
        else
            let $parent := $start-cs/parent::citeStructure
            let $range :=
                if (exists($parent)) then
                    $parent/citeStructure[. is $start-cs or (. >> $start-cs and not(. >> $end-cs))]
                else
                    ($start-cs)
            let $level := max((1, count($start-cs/ancestor::citeStructure)))
            let $parent-id :=
                if ($start-cs/parent::citeStructure/parent::citeStructure) then
                    string($start-cs/parent::citeStructure/@identifier)
                else
                    ()
            for $cs in $range
            return
                dts:citable-units-from-odd($cs, $doc, $odd, dts:depth-limit($down, $level), $level, $parent-id)
};

declare %private function dts:heading($root as item()?, $odd as xs:string) {
    if (empty($root)) then
        ()
    else 
        typeswitch ($root)
            case attribute() | text() | xs:string return
                $root/string()
            default return
                $pm-config:web-transform($root, map { "root": $root, "mode": "toc" }, $odd)
};

declare %private function dts:get-identifier($node as node()?) {
    if (empty($node)) then
        ()
    else
        head(($node/@xml:id/string(), "exist:" || util:node-id($node)))
};

declare %private function dts:resolve-fragment($doc as document-node(), $ref as xs:string?, $start as xs:string?, $end as xs:string?) as node()* {
    if (exists($start) and exists($end)) then
        let $start-node := dts:resolve-ref-node($doc, $start)
        let $end-node := dts:resolve-ref-node($doc, $end)
        return
            if (empty($start-node) or empty($end-node)) then ()
            else
                ($start-node | $start-node/following-sibling::*[not(. >> $end-node)])
    else if (empty($ref)) then
        $doc
    else
        dts:resolve-ref-node($doc, $ref)
};

(:~
 : Development helper: transform a data document with an ODD in a given mode.
 : Defaults: editions/test-nested.xml, dts.odd, mode=dts-cite-pages.
 :)
declare function dts:transform($request as map(*)) {
    let $raw-document := normalize-space(string(($request?parameters?document, "")[1]))
    let $raw-odd := normalize-space(string(($request?parameters?odd, "")[1]))
    let $raw-mode := normalize-space(string(($request?parameters?mode, "")[1]))
    let $document-rel :=
        if ($raw-document = "") then
            "editions/test-nested.xml"
        else
            replace($raw-document, "^/+", "")
    let $odd :=
        if ($raw-odd = "") then
            "dts.odd"
        else
            replace($raw-odd, "^.*/", "")
    let $mode := if ($raw-mode = "") then "dts-cite-pages" else $raw-mode
    let $doc-path := $config:data-root || "/" || $document-rel
    let $odd-path := $config:odd-root || "/" || $odd
    return
        if (contains($document-rel, "..") or starts-with($document-rel, "/")) then
            error($errors:BAD_REQUEST, "Invalid document path")
        else if (not(doc-available($doc-path))) then
            error($errors:NOT_FOUND, "Document not found: " || $document-rel)
        else if (not(doc-available($odd-path))) then
            error($errors:NOT_FOUND, "ODD not found: " || $odd)
        else
            let $doc := doc($doc-path)
            let $roots :=
                if (exists($doc//tei:text)) then
                    $doc//tei:text
                else
                    $doc/*
            let $output :=
                for $node in $roots
                return
                    $pm-config:web-transform($node, map { "root": $doc, "mode": $mode }, $odd)
            return
                if (empty($output)) then
                    error($errors:NOT_FOUND, "Transform produced no output for mode=" || $mode)
                else
                    router:response(
                        200,
                        "application/xml",
                        <dts-transform xmlns="https://e-editiones.org/ns/dts"
                            document="{$document-rel}"
                            odd="{$odd}"
                            mode="{$mode}">
                            {$output}
                        </dts-transform>
                    )
};