xquery version "3.1";

(:~
 : Installation steps of the IIIF profile, called by post-install.xql (see "generator" in the
 : config.json of the profile).
 :)
module namespace iiif-install="https://e-editiones.org/api/iiif/install";

(:~
 : Create the collection which caches the size of IIIF images. It belongs to the group
 : api-network.xql runs as, so the cache can be filled whoever requests a manifest.
 :
 : @param $target the collection of the app
 : @param $user the owner of the app
 : @param $group the group which has network access
 :)
declare function iiif-install:create-cache($target as xs:string, $user as xs:string, $group as xs:string) {
    let $cache := xs:anyURI($target || "/iiif-cache")
    return (
        if (xmldb:collection-available($cache)) then () else xmldb:create-collection($target, "iiif-cache")[2],
        sm:chown($cache, $user),
        sm:chgrp($cache, $group),
        sm:chmod($cache, "rwxrwxr-x")
    )
};
