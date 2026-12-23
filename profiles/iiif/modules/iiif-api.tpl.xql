(:~
 : Open API module to generate a IIIF presentation manifest.
 : By default walks through all pb in the document, using the @facs
 : attribute to resolve images. It contacts the configured image api service
 : to retrieve measurements for each image.
 :
 : While the XQuery code is quite generic, it may need to be adjusted for
 : concrete use-cases.
 :
 : The general assumption is that for each milestone element in the TEI (usually a pb or milestone),
 : a canvas is created, containing one image. The image service URL is generated
 : by appending the string returned by iiif:milestone-id to $iiif:IMAGE_API_BASE.
 : The canvas id will correspond to $iiif:CANVAS_ID_PREFIX with iiif:milestone-id appended.
 :)
module namespace iiif="https://e-editiones.org/api/iiif";

import module namespace iiifc="https://e-editiones.org/api/iiif/config" at "iiif-config.xqm";
import module namespace http="http://expath.org/ns/http-client" at "java:org.exist.xquery.modules.httpclient.HTTPClientModule";
import module namespace config="http://www.tei-c.org/tei-simple/config" at "config.xqm";

declare namespace tei="http://www.tei-c.org/ns/1.0";

(:~
 : The text of an HTTP response body. eXist 7's EXPath HTTP client returns a JSON or other
 : text body as xs:string, as the EXPath HTTP Client spec has it; eXist 6's returned it as
 : xs:base64Binary.
 :)
declare %private function iiif:body-text($body as item()) as xs:string {
    if ($body instance of xs:string) then
        $body
    else
        util:binary-to-string(xs:base64Binary($body))
};

(:~
 : Collection caching the dimensions of images, so a manifest does not need one request to
 : the image server per page. It holds one document per TEI document, listing the sizes
 : of all its images. Created by post-install.xql and writable by the group the manifest
 : query runs as.
 :)
declare variable $iiif:CACHE := $config:app-root || "/iiif-cache";

(:~
 : Get the dimensions of the images with the given ids, used by the document $doc. Sizes
 : are read from the document's cache entry; only images missing there are requested from
 : the IIIF image api. Images the image server does not know are remembered as well and
 : only requested again once the document has changed. The cache entry is rewritten when
 : something was requested or images were removed from the document.
 : Returns a map from image id to a map with width and height. Images the image server
 : does not know are left out.
 :)
declare %private function iiif:image-sizes($doc as node(), $ids as xs:string*) as map(*) {
    let $ids := distinct-values($ids)
    let $docUri := document-uri(root($doc))
    let $modified := xmldb:last-modified(util:collection-name(root($doc)), util:document-name(root($doc)))
    let $cacheName := util:hash($docUri, "md5") || ".xml"
    let $cachePath := $iiif:CACHE || "/" || $cacheName
    let $entry := if (doc-available($cachePath)) then doc($cachePath)/images else ()
    (: unknown images are tried again if the document changed since they were checked :)
    let $retryUnknown := empty($entry/@modified) or xs:dateTime($entry/@modified) lt $modified
    (: image id -> size, or an empty map for an image the image server does not know :)
    let $cached := map:merge(
        for $image in $entry/image
        where $image/@width or not($retryUnknown)
        return
            map:entry($image/@id/string(),
                if ($image/@width and $image/@height) then
                    map { "width": xs:integer($image/@width), "height": xs:integer($image/@height) }
                else
                    map {}
            ),
        map { "duplicates": "use-last" }
    )
    let $toFetch := $ids[not(map:contains($cached, .))]
    let $fetched := map:merge(
        for $id in $toFetch
        let $info := iiif:fetch-image-info($id)
        return
            map:entry($id,
                if (exists($info?width) and exists($info?height)) then
                    map { "width": xs:integer($info?width), "height": xs:integer($info?height) }
                else
                    map {}
            )
    )
    let $all := map:merge(
        for $id in $ids
        return
            map:entry($id, head(($fetched($id), $cached($id))))
    )
    let $_ :=
        if (exists($toFetch) or map:keys($cached)[not(. = $ids)]) then
            iiif:cache-image-sizes($cacheName, $docUri, $modified, $all)
        else
            ()
    return
        map:merge(
            for $id in $ids
            where exists($all($id)?width)
            return
                map:entry($id, $all($id))
        )
};

(:~ Contact the IIIF image api to get the dimensions of an image :)
declare %private function iiif:fetch-image-info($path as xs:string) {
    let $request := <http:request method="GET" href="{string-join(($iiifc:IMAGE_API_BASE, $path), '/')}/info.json"/>
    let $response := config:send-request($request, (), ())
    return
        if ($response[1]/@status = 200) then
            let $data := iiif:body-text($response[2])
            return
                parse-json($data)
        else
            ()
};

(:~
 : Store the image sizes of a document in the cache, an image without size being one the image
 : server does not know. Failing to cache never breaks the manifest.
 :)
declare %private function iiif:cache-image-sizes($name as xs:string, $docUri as xs:string,
    $modified as xs:dateTime, $sizes as map(*)) {
    if (xmldb:collection-available($iiif:CACHE)) then
        try {
            xmldb:store($iiif:CACHE, $name,
                <images doc="{$docUri}" modified="{$modified}">
                {
                    for $id in map:keys($sizes)
                    order by $id
                    return
                        <image id="{$id}">
                        {
                            if (exists($sizes($id)?width)) then (
                                attribute width { $sizes($id)?width },
                                attribute height { $sizes($id)?height }
                            ) else
                                ()
                        }
                        </image>
                }
                </images>
            )[2]
        } catch * {
            util:log("WARN", "IIIF: could not cache image sizes for " || $docUri || ": " || $err:description)
        }
    else
        ()
};

(:~
 : Create the list of canvases: for each pb element in the document, one canvas is output.
 :)
declare %private function iiif:canvases($doc as node()) {
    let $milestones := iiifc:milestones($doc)
    let $sizes := iiif:image-sizes($doc, $milestones ! iiifc:milestone-id(.))
    for $pb in $milestones
    let $id := iiifc:milestone-id($pb)
    let $info := $sizes($id)
    where exists($info)
    return
        map {
            "@id": $iiifc:CANVAS_ID_PREFIX || $id,
            "@type": "sc:Canvas",
            "label":  [[ $context?features?iiif?page_label ]],
            "width": $info?width,
            "height": $info?height,
            "images": [
                map {
                    "@type": "oa:Annotation",
                    "motivation": "sc:painting",
                    "resource": map {
                        "@id": string-join(($iiifc:IMAGE_API_BASE, $id), '/') || "/full/max/0/default.jpg",
                        "@type": "dctypes:Image",
                        "format": "image/jpeg",
                        "width": $info?width,
                        "height": $info?height,
                        "service": map {
                            "@context": "http://iiif.io/api/image/2/context.json",
                            "@id": string-join(($iiifc:IMAGE_API_BASE, $id), '/'),
                            "profile": "http://iiif.io/api/image/2/level2.json"
                        }
                    },
                    "on": $iiifc:CANVAS_ID_PREFIX || $id
                }
            ],
            "rendering": [
                map {
                    "@id": iiif:link("api/parts/" || encode-for-uri(config:get-relpath($doc)) || "/html") || 
                        "?root=" || util:node-id($pb),
                    "format": "text/html",
                    "label": "Transcription of page"
                }
            ]
        }
};

(:~ Generate absolute link to be used in the "rendering" property :)
declare %private function iiif:link($relpath as xs:string) {
    let $host := request:get-scheme() || "://" || request:get-server-name()
    let $port :=
        if (request:get-server-port() = (80, 443)) then
            ()
        else
            ":" || request:get-server-port()
    return
        string-join(($host, $port, replace($config:context-path || "/" || $relpath, "//", "/")))
};

(:~
 : Generate a IIIF presentation manifest. Assumes that the source TEI document
 : has pb elements with a facs attribute pointing to the image.
 :)
declare function iiif:manifest($request as map(*)) {
    let $id := $request?parameters?path
    let $document := config:get-document($id)

    let $doc :=
        typeswitch ($document)
            case document-node() return
                $document/child::*
            default return
                $document
    
    let $canvases := iiif:canvases($doc)
    return
        map:merge((
            map {
                "@context": "http://iiif.io/api/presentation/2/context.json",
                "@id": "https://e-editiones.org/manifest.json",
                "@type": "sc:Manifest",
                "sequences": [
                    map {
                        "@type": "sc:Sequence",
                        "canvases": array { $canvases }
                    }
                ]
            },
            iiifc:metadata($doc, $id)
        ), map { "duplicates": "use-last" })
};

(:~
 : Get the facsimiles that are relevant for the given document file
 :)
declare function iiif:facsimiles ($request as map(*)) {
    let $id := $request?parameters?path
    let $document := config:get-document($id)
    let $milestones := iiifc:milestones($document)
    let $entries := for $milestone in $milestones
      return map:entry(($milestone/@facs, $milestone/@url)[1], $iiifc:IMAGE_API_BASE || iiifc:milestone-id($milestone))
    return map:merge($entries, map { "duplicates": "use-last" })
};
