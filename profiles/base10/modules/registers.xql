xquery version "3.1";

module namespace rapi="http://teipublisher.com/api/registers";

import module namespace router="http://e-editiones.org/roaster";
import module namespace errors = "http://e-editiones.org/roaster/errors";
import module namespace config="http://www.tei-c.org/tei-simple/config" at "config.xqm";
import module namespace pm-config="http://www.tei-c.org/tei-simple/pm-config" at "pm-config.xql";
import module namespace tpu="http://www.tei-c.org/tei-publisher/util" at "../util.xql";

declare namespace tei="http://www.tei-c.org/ns/1.0";

declare function rapi:html($request as map(*)) {
    rapi:generate-html($request, "web")
};

declare %private function rapi:generate-html($request as map(*), $outputMode as xs:string) {
    let $xml := rapi:entry($request)
    return
        if (exists($xml)) then
            let $config := tpu:parse-pi(root($xml), ())
            let $out := 
                if ($outputMode = 'print') then
                    $pm-config:print-transform($xml, map { "root": $xml, "webcomponents": 7 }, $config?odd)
                else
                    $pm-config:web-transform($xml, map { "root": $xml, "webcomponents": 7 }, $config?odd)
            
            return
                $out
        else
            error($errors:NOT_FOUND, "Document " || $request?parameters?id || " not found")
};

(:~
 : Resolve register entry by id and type and return the record for use in the editing form
 : If a record doesn't exist, use the default record template for a given register type
 :)
declare function rapi:entry($request as map(*)) {
    let $id := xmldb:decode($request?parameters?id)
    let $entry := collection($config:register-root)/id($id)
    let $type := xmldb:decode($request?parameters?type)

    return
      if ($id) then
            if ($entry) then
                $entry
            else
                let $entry-template := $config:register-map?($type)?default
                return
                    collection($config:register-root)/id($entry-template)/child::*
        else
            error($errors:BAD_REQUEST, "No " || $type || " entry id specified")
};

(: TODO rewrite, removing entry by id (with update delete) not the filename :)

declare function rapi:delete($request as map(*)) {
    let $id := xmldb:decode($request?parameters?id)
    let $type := xmldb:decode($request?parameters?type)
    let $entry := collection($config:register-root)/id($id)

    return
      if ($entry) then
            (: let $del := xmldb:remove(util:collection-name($doc), util:document-name($doc)) :)   
            let $del := 'cant delete entire file'

            return (
                session:set-attribute($config:session-prefix || ".works", ()),
                router:response(204, 'Entry not deleted, this feature is not yet implemented')
            )
        else
            error($errors:NOT_FOUND, "Entry for " || $type || ": " || $id || " not found")
};

(:~
 : Save register entry coming from the editing form
 : If a record exists with this id it is updated, otherwise a new one is created
:)
declare function rapi:save($request as map(*)) {

    let $user := request:get-attribute("teipublisher.com.login.user")
    let $body := $request?body/*[1]

    let $type := local-name($body)
    let $type := switch($type) 
                    case "org" return "organization" 
                    case "bibl" return "work" 
                    (: <category> is the element, "term" the register-map key - and the key is
                     : what <type>-NEW placeholders, rapi:next() and insert-point use. :)
                    case "category" return "term"
                    default return $type
    let $id := ($body/@xml:id, $request?parameters?id)[1]

    let $data := rapi:prepare-record($body, $user, $type)
    (: Look the record up by the id it *had* (the `<type>-NEW` placeholder for a new entry, or
     : the entry's own id) - prepare-record may have replaced a placeholder with the next free
     : id, which by definition cannot exist yet, so the lookup correctly finds nothing and the
     : entry is added rather than overwriting an unrelated one. :)
    let $record := rapi:insert-point($type)/id($id)

    return
        if ($record) then
            (: update existing record :)
                (rapi:replace-entry($record, $data), 
                    $data,
                    map {"status": "updated"})
        else
                (rapi:add-entry($data, $type), 
                    $data,
                    map {"status": "created"})
};

declare function rapi:add-entry($record, $type) {
    let $target := rapi:insert-point($type)
    return
        update insert $record into $target
};

declare function rapi:replace-entry($record, $data) {
        update replace $record with $data
};

(:~
 : Return the insertion point to which a local authority record should be saved.
 :)
declare function rapi:insert-point($type as xs:string) {
    let $root := $config:register-map?($type)?id
    return 
    switch ($type)
        case "place" return
            collection($config:register-root)/id($root)//tei:listPlace
        case "organization" return
            collection($config:register-root)/id($root)//tei:listOrg
        case "term" return
            collection($config:register-root)/id($root)//tei:taxonomy
        case "work" return
            collection($config:register-root)/id($root)//tei:listBibl
        default return
            collection($config:register-root)/id($root)//tei:listPerson
};

(: Adjust content of a register entry coming from the editing form
 : if xml:id is a new entry placeholder, find the next available id
 : add resp and when attributes 
 : all the rest is just passed
 :
 : Applies to *every* entry type, not just person and place: the editor opens any type as
 : "<type>-NEW" and PUTs it back to that same path, so a <bibl>/<org>/<category> used to be
 : stored with the literal placeholder id - every new work overwrote the previous one, and a
 : reload could not find the entry under the id the document now references.
 : The placeholder is "$type-NEW" with $type as the register-map key (so "term", not
 : "category"); rapi:save normalises the element name to that key before calling this.
 :)
declare function rapi:prepare-record($node as item()*, $resp, $type) {
    let $new := $type || '-NEW'
    let $existing := string($node/@xml:id)

    let $id :=
        if (empty($existing) or $existing = $new) then
            rapi:next($type)
        else
            $existing

    return
        element {node-name($node)} {
            (: copy attributes, replacing the identity and stamping the editor's changes :)
            for $att in $node/@* except ($node/@xml:id, $node/@resp, $node/@when)
                return
                    $att
            ,
            attribute xml:id {$id}
            ,
            attribute when {format-date(current-date(), '[Y]-[M,2]-[D,2]')}
            ,
            attribute resp {$resp}
            ,
            for $child in $node/node()
                return $child
        }
};

(:~ 
: Determine next available id starting with a prefix chosen for a register type 
: prefixes for each type are specified in $config:register-map

: Algorithm assumes the trailing part of existing ids to be an integer, so it can use the next number 
: Numbers are padded with leading zeros
:)
declare function rapi:next($type) {
    let $config := $config:register-map?($type)

    let $all-ids := 
    switch ($type)
        case 'place'
            return collection($config:register-root)/id($config?id)//tei:place[starts-with(@xml:id, $config?prefix)]/substring-after(@xml:id, $config?prefix)
        case 'organization'
            return collection($config:register-root)/id($config?id)//tei:org[starts-with(@xml:id, $config?prefix)]/substring-after(@xml:id, $config?prefix)
        case 'term'
            return collection($config:register-root)/id($config?id)//tei:category[starts-with(@xml:id, $config?prefix)]/substring-after(@xml:id, $config?prefix)
        case 'work'
            return collection($config:register-root)/id($config?id)//tei:bibl[@type eq 'work'][starts-with(@xml:id, $config?prefix)]/substring-after(@xml:id, $config?prefix)
        default 
            return collection($config:register-root)/id($config?id)//tei:person[starts-with(@xml:id, $config?prefix)]/substring-after(@xml:id, $config?prefix)
    
    let $numeric-ids := for $id in $all-ids return if ($id castable as xs:integer) then $id else ()
    let $last := if (count($all-ids)) then sort($numeric-ids)[last()] else 1
    let $next :=
            try {
                xs:integer($last) + 1
            } catch * {
                1
            }
    
    return $config?prefix || rapi:pad($next, 6)

};

declare function rapi:pad($value, $len) {
    if (string-length($value) < $len) then 
        rapi:pad('0' || $value, $len)
    else 
        $value
};


declare function rapi:query-register($request as map(*)) {
    let $type := $request?parameters?type
    let $query := $request?parameters?query
    return
        array {
            rapi:query($type, $query)
        }
};

(:~
 : Query the local register for existing authority entries matching the given type and query string. 
 :)
declare function rapi:query($type as xs:string, $query as xs:string?) {
    try {
        switch ($type)
            case "place" return
                for $place in collection($config:register-root)//tei:place[ft:query(tei:placeName, $query)]
                return
                    map {
                        "id": $place/@xml:id/string(),
                        "label": $place/tei:placeName[@type="main"]/string(),
                        "details": ``[`{$place/tei:note/string()}` - `{$place/tei:country/string()}`, `{$place/tei:region/string()}`]``,
                        "link": rapi:entry-link($place)
                    }
            case "person" return
                for $person in collection($config:register-root)//tei:person[ft:query(tei:persName, $query)]
                let $birth := $person/tei:birth/tei:date/@when
                let $death := $person/tei:death/tei:date/@when
                let $dates := 
                    if ($birth) then
                        string-join(($birth, $death), " – ")
                    else
                        ()
                return
                    map {
                        "id": $person/@xml:id/string(),
                        "label": $person/tei:persName[@type="main"]/string(),
                        "details": ``[`{$dates}`; `{$person/tei:note/string()}`]``,
                        "link": rapi:entry-link($person)
                    }
            case "organization" return
                for $org in collection($config:register-root)//tei:org[ft:query(tei:orgName, $query)]
                return
                    map {
                        "id": $org/@xml:id/string(),
                        "label": $org/tei:orgName[@type="main"]/string(),
                        "details": $org/tei:note/string(),
                        "link": rapi:entry-link($org)
                    }
            case "term" return
                for $term in collection($config:register-root)//tei:taxonomy[ft:query(tei:category, $query)]
                return
                    map {
                        "id": $term/@xml:id/string(),
                        "label": $term/tei:catDesc/string()
                    }
            case "work" return
                for $bibl in collection($config:register-root)//tei:bibl[ft:query(tei:title, $query)]
                return
                    map {
                        "id": $bibl/@xml:id/string(),
                        "label": $bibl/tei:title[@type="main"]/string(),
                        "details": ``[`{$bibl/tei:author}`; `{$bibl/tei:note/string()}`]``,
                        "link": rapi:entry-link($bibl)
                    }
            default return
                ()
    } catch * {
        ()
    }
};


(:~ The human-facing URL of a register entry: the first <ptr> target recorded on it
 : (geonames, wikidata, gnd, ... - see rapi:create-record), or, failing that, a GND URI
 : derived from the entry's own <idno type="GND">/<@xml:id>.
 :
 : Only the *first* target: an entry may carry many <ptr>s (a geonames one plus info links to
 : Wikipedia etc.), and concatenating them used to yield a broken URL like
 : "https://www.geonames.org/undefined" (the client ended up with the whole sequence). The GND
 : fallback matters because copies made by rapi:create-record store the identifier as
 : <idno type="GND"> rather than duplicating it as a <ptr> - without it such an entry would
 : report no external link through the register API while the reconcile profile's own "link"/
 : "gnd" extend properties (reconcile-config.xql's entity-link) do report one. Both sides must
 : agree: annotate's `link=link` mapping reads the candidate's link.
 :)
declare function rapi:entry-link($entry as element()?) as xs:string? {
    let $target := ($entry/tei:ptr/@target/string())[1]
    return
        if (exists($target) and $target != "") then
            $target
        else
            rapi:gnd-uri(
                (($entry/tei:idno[@type = "GND"], $entry/@xml:id)[1]) ! string(.)
            )
};

(:~
 : Normalize a GND identifier as supplied by an authority connector into a canonical GND
 : URI. Accepts a full URI ("https://d-nb.info/gnd/118540238"), a bare number
 : ("118540238") and the local "gnd-<number>" convention this demo's register data uses
 : ("gnd-118540238", e.g. as xml:id of copied GND persons). Returns the empty sequence for
 : anything else - an arbitrary id is not a GND identifier.
 :)
declare function rapi:gnd-uri($value as xs:string?) as xs:string? {
    let $v := normalize-space($value)
    return
        if ($v = "") then
            ()
        else if (starts-with($v, "http://d-nb.info/gnd/") or starts-with($v, "https://d-nb.info/gnd/")) then
            $v
        else if (starts-with($v, "gnd-")) then
            "https://d-nb.info/gnd/" || substring-after($v, "gnd-")
        else if (matches($v, "^[0-9]+(-[0-9]+)?$")) then
            "https://d-nb.info/gnd/" || $v
        else
            ()
};

(:~
 : Provenance of a copied record: which connector/authority it was taken from (@source,
 : passed in by Custom.select() as the selected candidate's provider) and when (@synced).
 : Rendered as attributes on every record rapi:create-record builds, so a local copy can
 : always be traced back to (and re-synced from) its origin instead of looking like
 : hand-entered data.
 :)
declare %private function rapi:provenance-attributes($data as map(*)) {
    (
        if (normalize-space(string($data?source)) != "") then
            attribute source { string($data?source) }
        else
            (),
        attribute synced { format-date(current-date(), "[Y]-[M,2]-[D,2]") }
    )
};

(:~ Keys of a connector record which rapi:identifier-elements must not turn into an
 : <idno>/<ptr>: either rendered by the type-specific part of rapi:create-record already
 : (name, note, gender, dates, coordinates, ...), purely structural, or a display-only
 : pseudo-property (portrait, avg-title-length) which must never be stored as if it were
 : an identifier. "gnd" is handled separately (normalized to a canonical URI). :)
declare %private variable $rapi:COPY-SKIP-KEYS := (
    "id", "name", "note", "source", "synced", "link", "links", "portrait",
    "avg-title-length", "gender", "birth", "death", "placeOfBirth", "placeOfDeath",
    "professionOrOccupation", "firstAuthor", "fcl", "fcode", "lat", "lng", "geo",
    "country", "region", "type"
);

(:~
 : Turn any remaining identifier-like property of a connector record into TEI: a URI
 : becomes <ptr type="{name}" target="..."/>, anything else <idno type="{name}">value</idno>.
 : This is what makes a local copy a faithful snapshot - identifiers the register has no
 : column of its own for (wikidata, geonames, orsid, ...) are kept as plain, human-editable
 : TEI instead of being dropped, and are available again through the reconciliation
 : profile's own <ptr>/<idno>-backed extend properties. Arrays/maps are skipped: those are
 : the connector-specific shapes handled by the per-type part of rapi:create-record.
 :)
declare %private function rapi:identifier-elements($data as map(*)) {
    for $key in map:keys($data)
    let $value := $data($key)
    where not($key = $rapi:COPY-SKIP-KEYS)
        and not($value instance of array(*))
        and not($value instance of map(*))
        and normalize-space(string($value)) != ""
    let $name := if ($key = "gnd") then "GND" else $key
    let $uri := if ($key = "gnd") then rapi:gnd-uri(string($value)) else ()
    order by $name
    return
        if ($key = "gnd") then
            if (exists($uri)) then
                <idno xmlns="http://www.tei-c.org/ns/1.0" type="GND">{$uri}</idno>
            else
                ()
        else if (matches(string($value), "^https?://")) then
            <ptr xmlns="http://www.tei-c.org/ns/1.0" type="{$name}" target="{string($value)}"/>
        else
            <idno xmlns="http://www.tei-c.org/ns/1.0" type="{$name}">{string($value)}</idno>
};

(:~
 : Create a local copy of an external authority record (like GND) based on the given type, id and data
 : passed in by the client.

 Data available in $data parameter is governed by the authority connector, see e.g. gnd.js in tei-publisher-components.
 The result is a faithful snapshot: the connector's own prose is mapped onto the register's
 TEI structure and every other identifier it offered is kept as <idno>/<ptr> (see
 rapi:identifier-elements), together with @source/@synced provenance. Values the connector
 did not provide must not leave bogus attributes or empty identifier elements behind -
 a match from a service which is not GeoNames, for instance, has no fcl/fcode and no
 "links" array.
 :)
declare function rapi:create-record($type as xs:string, $id as xs:string, $data as map(*)) {
    switch ($type)
        case "place" return
            <place xmlns="http://www.tei-c.org/ns/1.0" xml:id="{$id}">
                {
                    rapi:provenance-attributes($data),
                    if (exists($data?fcl) and exists($data?fcode)) then
                        attribute type { string($data?fcl) || "." || string($data?fcode) }
                    else
                        ()
                }
                <placeName type="main">{$data?name}</placeName>
                <placeName type="sort">{$data?name}</placeName>
                {
                    let $coords :=
                        if (exists($data?lat) and exists($data?lng)) then
                            string-join((string($data?lat), string($data?lng)), ' ')
                        else if (exists($data?geo)) then
                            (: some services hand over a single "lat,lng" property instead :)
                            normalize-space(replace(string($data?geo), "\s*,\s*", " "))
                        else
                            ()
                    return
                        if (exists($coords)) then
                            <location>
                                <geo>{$coords}</geo>
                            </location>
                        else
                            ()
                }
                {
                    if (exists($data?country)) then <country>{string($data?country)}</country> else (),
                    if (exists($data?region)) then <region>{string($data?region)}</region> else ()
                }
                <note></note>
                {
                    if (exists($data?links?1)) then
                        <ptr type="geonames" target="{string($data?links?1)}"/>
                    else
                        ()
                }
                {
                    if (count($data?links) gt 1) then
                        array:subarray($data?links, 2) => array:for-each(function ($link) {
                            <ptr xmlns="http://www.tei-c.org/ns/1.0" type="info" target="{string($link)}"/>
                        })
                    else
                        ()
                }
                {rapi:identifier-elements($data)}
            </place>
        case "person" return
            <person xmlns="http://www.tei-c.org/ns/1.0" xml:id="{$id}">
                {rapi:provenance-attributes($data)}
                <persName type="main">{$data?name}</persName>
                <persName type="sort">{$data?name}</persName>
                {rapi:normalize-gender($data?gender?*)}
                {
                    if (exists($data?birth)) then
                        <birth>
                            <date when="{$data?birth}"/>
                            {
                                rapi:process-array($data?placeOfBirth, function($item) {
                                    <placeName xmlns="http://www.tei-c.org/ns/1.0" ref="{$item?id}">{$item?label}</placeName>                       
                                })
                            }
                        </birth>
                    else
                        (),
                    if (exists($data?death)) then
                        <death>
                            <date when="{$data?death}"/>
                            {
                                rapi:process-array($data?placeOfDeath, function($item) {
                                    <placeName xmlns="http://www.tei-c.org/ns/1.0" ref="{$item?id}">{$item?label}</placeName>                       
                                })
                            }
                        </death>
                    else
                        ()
                }
                <note type="bio">{$data?note}</note>
                {
                    if (exists($data?professionOrOccupation)) then
                        for $prof in $data?professionOrOccupation?*
                        return
                            <occupation ref="{$prof?id}">{$prof?label}</occupation>
                    else
                        ()
                }
                {rapi:identifier-elements($data)}
            </person>
        case "organization" return
            <org xmlns="http://www.tei-c.org/ns/1.0" xml:id="{$id}">
                {rapi:provenance-attributes($data)}
                <orgName type="main">{$data?name}</orgName>
                <orgName type="sort">{$data?name}</orgName>
                <note>{$data?note}</note>
                {rapi:identifier-elements($data)}
            </org>
        case "term" return
            <category xmlns="http://www.tei-c.org/ns/1.0" xml:id="{$id}">
                {rapi:provenance-attributes($data)}
                <catDesc>{$data?name}</catDesc>
                {rapi:identifier-elements($data)}
            </category>
        case "work" return
            <bibl xmlns="http://www.tei-c.org/ns/1.0" xml:id="{$id}" type="work">
                {rapi:provenance-attributes($data)}
                <title type="main">{$data?name}</title>
                {
                    rapi:process-array($data?firstAuthor, function($item) {
                        <author xmlns="http://www.tei-c.org/ns/1.0">{$item?label}</author>
                    })
                }
                <note>{$data?note}</note>
                {rapi:identifier-elements($data)}
            </bibl>
        default return
            ()
};

declare %private function rapi:process-array($arrayOrAtomic, $callback as function(*)) {
    typeswitch($arrayOrAtomic)
        case array(*) return
            array:for-each($arrayOrAtomic, $callback)
        default return
            for $item in $arrayOrAtomic
            return
                $callback($item)
};

(: normalize GND gender values for common cases :)
declare function rapi:normalize-gender($values) {
    for $gender in $values
        return
            switch ($gender?id)
                case "https://d-nb.info/standards/vocab/gnd/gender#male"
                    return 
                        <gender value="M" xmlns="http://www.tei-c.org/ns/1.0">male</gender>
                case "https://d-nb.info/standards/vocab/gnd/gender#female"
                    return 
                        <gender value="F" xmlns="http://www.tei-c.org/ns/1.0">female</gender>
                case "https://d-nb.info/standards/vocab/gnd/gender#notKnown"
                    return 
                        <gender value="U" xmlns="http://www.tei-c.org/ns/1.0">unknown</gender>
                default
                    return 
                        <gender value="{$gender?id}" xmlns="http://www.tei-c.org/ns/1.0">{$gender?label}</gender>
};
(:~
 : For the given local authority entry, return a sequence of other strings (e.g. alternate names) 
 : which should be used when parsing the text for occurrences.

 :)
declare function rapi:local-search-strings($type as xs:string, $entry as element()?) {
    switch($type)
        case "place" return $entry/tei:placeName/string()
        case "organization" return $entry/tei:orgName/string()
        case "term" return $entry/tei:catDesc/string()
        case "work" return $entry/tei:title/string()
        default return $entry/tei:persName/string()
};


(:~
 : Save a local copy of an authority entry - if it has not been stored already -
 : based on the information provided by the client.
 :
 : Dispatches the actual record creation to rapi:create-record.
 :)
declare function rapi:save-local-copy($request as map(*)) {
    let $data := $request?body
    let $type := $request?parameters?type
    let $id := xmldb:decode($request?parameters?id)
    let $record := collection($config:register-root)/id($id)
    return
        if ($record) then
            map {
                "status": "found"
            }
        else
            let $record := rapi:create-record($type, $id, $data)
            let $target := rapi:insert-point($type)
            return 
                if (sm:has-access(xs:anyURI(document-uri(root($target))), "w")) then
                (
                    update insert $record into $target,
                    map {
                        "status": "updated"
                    }
                ) else
                    error($errors:FORBIDDEN, "Permission denied")
};

(:~ 
 : Search for an authority entry in the local register.
:)
declare function rapi:register-entry($request as map(*)) {
    let $type := $request?parameters?type
    let $id := $request?parameters?id
    let $format := $request?parameters?format
    let $entry := collection($config:register-root)/id($id)
    return
        if ($entry) then
            switch ($format)
                case "xml" return
                    router:response(200, "application/xml", $entry)
                default return
                    let $strings := rapi:local-search-strings($type, $entry)
                    return
                        map {
                            "id": $entry/@xml:id/string(),
                            "strings": array { $strings },
                            "details": <div>{$pm-config:web-transform($entry, map {}, "annotations.odd")}</div>
                        }
        else
            error($errors:NOT_FOUND, "Entry for " || $id || " not found")
};

declare function rapi:form-template($request as map(*)) {
    collection($config:register-forms)/id($request?parameters?id)/child::*
};