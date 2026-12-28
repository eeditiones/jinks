xquery version "3.1";

import module namespace xdb="http://exist-db.org/xquery/xmldb";

(: The following external variables are set by the repo:deploy function :)

(: file path pointing to the exist installation directory :)
declare variable $home external;
(: path to the directory containing the unpacked .xar package :)
declare variable $dir external;
(: the target collection into which the app is deployed :)
declare variable $target external;

declare function local:mkcol-recursive($collection, $components) {
    if (exists($components)) then
        let $newColl := concat($collection, "/", $components[1])
        return (
            xdb:create-collection($collection, $components[1]),
            local:mkcol-recursive($newColl, subsequence($components, 2))
        )
    else
        ()
};

(: Helper function to recursively create a collection hierarchy. :)
declare function local:mkcol($collection, $path) {
    local:mkcol-recursive($collection, tokenize($path, "/"))
};

(: the root collection for apps does not exist if this is the first app to be installed :)
if (xdb:collection-available(repo:get-root())) then
    ()
else
    local:mkcol("/db", replace(repo:get-root(), "^/db/|/+$", "")),
local:mkcol(repo:get-root(), replace($target, "^.*/([^/]+)$", "$1")),

(: Store index.xql first: collection.xconf depends on it. The user and group declared in repo.xml
 : do not exist yet. eXist creates them after this script and makes them the owner of all files. :)
xdb:store-files-from-pattern($target, $dir, 'index.xql'),
(: store the collection configuration :)
local:mkcol("/db/system/config", $target),
xdb:store-files-from-pattern(concat("/system/config", $target), $dir, "*.xconf")