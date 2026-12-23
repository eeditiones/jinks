xquery version "3.1";

declare namespace output="http://www.w3.org/2010/xslt-xquery-serialization";

import module namespace roaster="http://e-editiones.org/roaster";
import module namespace vapi="http://teipublisher.com/api/view" at "api/view.xql";
import module namespace iiif="https://e-editiones.org/api/iiif" at "../iiif-api.xql";

(:~
 : Main query for the IIIF presentation manifest only. It runs setgid system-network
 : (set in post-install.xql), because building a manifest needs the dimensions of every
 : image from the IIIF image server, and since eXist-db 6.4.2 only members of dba or of the
 : network-access-group may let the server connect to a URL: guest readers could not get a
 : manifest otherwise. system-network owns no resources, so the setgid adds network access
 : and nothing else.
 :
 : The URLs requested are built from the configured image server and the facs attributes of
 : the document, never from the request. To keep it that way, the lookup only resolves the
 : manifest operation and its error handler: no other endpoint runs with network access.
 :)
declare variable $local:allowed := ("iiif:manifest", "vapi:handle-error");

declare option output:indent "no";

let $lookup := function($name as xs:string) {
    if ($name = $local:allowed) then
        try {
            function-lookup(xs:QName($name), 1)
        } catch * {
            ()
        }
    else
        ()
}
return
    roaster:route(("modules/iiif-api.json", "modules/lib/api.json"), $lookup)
