xquery version "3.0";

declare variable $exist:path external;
declare variable $exist:resource external;
declare variable $exist:controller external;
declare variable $exist:prefix external;
declare variable $exist:root external;

declare variable $allowOrigin := "*";

(:~
 : True if the query string has a parameter that makes eXist's REST server run a query
 : or return source code. A forward reaches the REST server, a forward to an XQuery
 : included, so such a request must be answered here. Names are decoded as the servlet
 : decodes them (%5Fquery is _query). Only the query string is read: reading parameters
 : via request:get-parameter would consume form-encoded request bodies.
 :)
declare function local:has-rest-param() as xs:boolean {
    some $param in tokenize(request:get-query-string(), "&amp;")
    satisfies (
        let $name := substring-before($param || "=", "=")
        return try { xmldb:decode($name) } catch * { $name }
    ) = ("_query", "_xpath", "_xsl", "_source")
};

(:~
 : Requests forwarded to a stored resource are limited to these methods: eXist's REST
 : server runs a query posted to a resource as form data or as an XML query document.
 :)
declare variable $local:resource-methods := ("GET", "HEAD", "OPTIONS");


if (local:has-rest-param()) then (
    response:set-status-code(400),
    <error>Invalid request: REST server parameters are not allowed</error>
)

else if ($exist:path eq '') then
    <dispatch xmlns="http://exist.sourceforge.net/NS/exist">
        <redirect url="{request:get-uri()}/"/>
    </dispatch>

else if ($exist:path eq "/") then
    (: forward root path to index.xql :)
    <dispatch xmlns="http://exist.sourceforge.net/NS/exist">
        <redirect url="index.html"/>
    </dispatch>

else if (matches($exist:path, "^/profiles/[^/]+/.+\.(json|js|css|md|png|svg|ttf|woff2)$", "s")
    and request:get-method() = $local:resource-methods) then
    let $name := replace($exist:path, "^/profiles/([^/]+)/.*$", "$1")
    let $internal := $exist:root || "/profiles/" || $name
    return
        if (xmldb:collection-available($internal)) then
            <dispatch xmlns="http://exist.sourceforge.net/NS/exist">
                <forward url="{$exist:controller}/{$exist:path}"/>
            </dispatch>
        else
            (: Library packages are not web applications. Read the file from the package repository. :)
            <dispatch xmlns="http://exist.sourceforge.net/NS/exist">
                <forward url="{$exist:controller}/modules/profile-resource.xql">
                    <add-parameter name="path" value="{$exist:path}"/>
                </forward>
            </dispatch>

else if (matches($exist:path, "\.(json|js|css|md|png|svg|ttf|woff2)$", "s")
    and request:get-method() = $local:resource-methods) then
    <dispatch xmlns="http://exist.sourceforge.net/NS/exist">
        <forward url="{$exist:controller}/{$exist:path}"/>
    </dispatch>

(: all other requests are passed on the Open API router :)
else
let $file := if (matches($exist:path, "^/api/(generator/[^/]+/deploy|actions/[^/]+)")) then 'deploy-api.xql' else 'api.xql'

return <dispatch xmlns="http://exist.sourceforge.net/NS/exist">
        <forward url="{$exist:controller}/modules/{$file}">
            <set-header name="Access-Control-Allow-Origin" value="{$allowOrigin}"/>
            { if ($allowOrigin = "*") then () else <set-header name="Access-Control-Allow-Credentials" value="true"/> }
            <set-header name="Access-Control-Allow-Methods" value="GET, POST, DELETE, PUT, PATCH, OPTIONS"/>
            <set-header name="Access-Control-Allow-Headers" value="Content-Type, api_key, Authorization"/>
            <set-header name="Access-Control-Expose-Headers" value="pb-start, pb-total"/>
        </forward>
    </dispatch>
