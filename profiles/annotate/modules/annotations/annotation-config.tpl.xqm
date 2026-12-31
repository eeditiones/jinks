xquery version "3.1";

module namespace anno="http://teipublisher.com/api/annotations/config";

import module namespace errors = "http://e-editiones.org/roaster/errors";
import module namespace config="http://www.tei-c.org/tei-simple/config" at "../config.xqm";

[% for $doctype in map:keys($context?features?annotate?configs) %]
[% let $config = $context?features?annotate?configs($doctype) %]
import module namespace [[ $doctype ]]="[[ $config?id ]]" at "[[ $config?path ]]";
[% endlet %]
[% endfor %]

(:~
 : Name of the attribute which holds an entity's *id* - config.json's
 : features.annotate.configs.tei.key, i.e. the same knob the TEI config module
 : (tei-annotation-config.xqm) is generated from.
 :
 : Used by base10's nlp.xql, which indexes the client-submitted entity properties map
 : ($entity?properties($anno-config:reference-key), the annotation form's serialized fields) and
 : compares ids for its duplicate check. It has to be the *tei* setting because that is the only
 : doctype the NER pipeline works on; per-doctype differences are handled by the dispatching
 : functions below, which each delegate to the doctype module.
 :)
declare variable $anno:reference-key := '[[ $context?features?annotate?configs?tei?key ]]';

(:~
 : Return the entity reference key for the given node.
 :)
declare function anno:get-key($node as element()) as xs:string? {
    let $doctype := config:document-type($node)
    return
        switch($doctype)
            [% for $doctype in map:keys($context?features?annotate?configs) %]
            case "[[ $doctype ]]" return
                [[ $doctype ]]:get-key($node)
            [% endfor %]
            default return
                error($errors:NOT_FOUND, "Unsupported doctype: " || $doctype)
};

(:~
 : Create XML for the given type, properties and content of an annotation and return it.
 : This function is called when annotations are merged into the original XML.
 :)
declare function anno:annotations($doctype as xs:string, $type as xs:string, $properties as map(*)?, $content as function(*)) {
    switch ($doctype)
        [% for $doctype in map:keys($context?features?annotate?configs) %]
        case "[[ $doctype ]]" return
            [[ $doctype ]]:annotations($type, $properties, $content)
        [% endfor %]
        default return
            error($errors:NOT_FOUND, "Unsupported doctype: " || $doctype)
};

(:~
 : Determine the entity type of the given node and return as string.
 :)
declare function anno:entity-type($node as element()) as xs:string? {
    head((
    [[ string-join(map:keys($context?features?annotate?configs) ! (. || ':entity-type($node)'), ', ') ]]
    ))
};

declare function anno:occurrences($type as xs:string, $key as xs:string) {
    [[ string-join(map:keys($context?features?annotate?configs) ! (. || ':occurrences($type, $key)'), ', ') ]]
};

(:~
 : Extend the document header with revision information and process annotations.
 : This function dispatches to the appropriate doctype-specific implementation.
 : The doctype is determined from the root element of the first node in $nodes.
 :)
declare function anno:extend-header($nodes as node()*, $log as map(*)?) {
    let $root-node :=
        if ($nodes[1] instance of document-node()) then
            $nodes[1]/*
        else if ($nodes[1] instance of element()) then
            $nodes[1]
        else
            $nodes[1]/..
    let $doctype := config:document-type($root-node)
    return
        switch ($doctype)
            [% for $doctype in map:keys($context?features?annotate?configs) %]
            case "[[ $doctype ]]" return
                [[ $doctype ]]:extend-header($nodes, $log)
            [% endfor %]
            default return
                $nodes
};