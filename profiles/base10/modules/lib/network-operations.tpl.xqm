xquery version "3.1";

(:~
 : The operations api-network.xql may call. Generated from the "network" property of the
 : "api" entries in config.json, which maps the name of an operation to its path.
 :)
module namespace network="http://teipublisher.com/api/network";

import module namespace vapi="http://teipublisher.com/api/view" at "api/view.xql";

[% for $module in $context?api?* %]
[% if exists($module?network) and $module?path %]
import module namespace [[ $module?prefix ]]="[[ $module?id ]]" at "../[[ $module?path ]]";
[% endif %]
[% endfor %]

declare variable $network:operations := (
    [% for $module in $context?api?* %]
    [% if exists($module?network) %]
    [% for $operation in map:keys($module?network) %]
    "[[ $operation ]]",
    [% endfor %]
    [% endif %]
    [% endfor %]
    (: the error handler used by some of the operations :)
    "vapi:handle-error"
);

(:~ The API specifications, in the same order as in api.xql :)
declare variable $network:specs := (
    [% for $module in reverse($context?api?*) %]
    [% if $module?spec %]
    "modules/[[ $module?spec ]]",
    [% endif %]
    [% endfor %]
    "modules/lib/api.json"
);

declare function network:lookup($name as xs:string) as function(*)? {
    if ($name = $network:operations) then
        try {
            function-lookup(xs:QName($name), 1)
        } catch * {
            ()
        }
    else
        ()
};
