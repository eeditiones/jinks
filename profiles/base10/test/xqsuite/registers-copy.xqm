xquery version "3.1";

(:~
 : XQSuite tests for the local-register copy contract implemented by
 : rapi:create-record / rapi:save-local-copy / rapi:entry-link (modules/registers.xql).
 :
 : Background: a match picked in the annotation editor is *copied* into the local register
 : (Custom.select() in tei-publisher-components POSTs the connector's own record to
 : /api/register/<type>/<id>, which reaches rapi:save-local-copy -> rapi:create-record).
 : The contract the client relies on:
 :
 :  1. the copy keeps the id the document will reference (the register's xml:id),
 :  2. it carries human-editable TEI prose (names, dates, places, notes) - not opaque
 :     connector JSON,
 :  3. external identifiers are stored as TEI: <idno type="GND">/<ptr type="...">, so the
 :     register itself is the snapshot and no further network round trip is needed,
 :  4. it records its provenance (@source) and when it was taken (@synced),
 :  5. data the connector did not provide must not leave bogus attributes/elements behind
 :     (no @type="undefined.undefined", no <ptr target=""/>).
 :
 : Run ad-hoc:
 :   import module namespace t="http://teipublisher.com/api/registers/copy/test"
 :     at "xmldb:exist:///db/apps/<abbrev>/test/xqsuite/registers-copy.xqm";
 :   test:suite(util:list-functions("http://teipublisher.com/api/registers/copy/test"))
 :)
module namespace t = "http://teipublisher.com/api/registers/copy/test";

import module namespace rapi = "http://teipublisher.com/api/registers" at "../../modules/registers.xql";

declare namespace tei = "http://www.tei-c.org/ns/1.0";
declare namespace test = "http://exist-db.org/xquery/xqsuite";

declare variable $t:GND-URI := "https://d-nb.info/gnd/118540238";

(:~ A lobid/GND-shaped record, i.e. what GND.getRecord() hands to create-record. :)
declare %private function t:gnd-person() as map(*) {
    map {
        "id": "118540238",
        "name": "Goethe, Johann Wolfgang von",
        "gnd": $t:GND-URI,
        "gender": array {
            map { "id": "https://d-nb.info/standards/vocab/gnd/gender#male", "label": "male" }
        },
        "birth": "1749-08-28",
        "death": "1832-03-22",
        "note": "deutscher Dichter",
        "placeOfBirth": array { map { "id": "frankfurt", "label": "Frankfurt am Main" } },
        "placeOfDeath": array { map { "id": "weimar", "label": "Weimar" } },
        "professionOrOccupation": array { map { "id": "dichter", "label": "Dichter" } },
        "source": "GND"
    }
};

(:~ A GeoNames getRecord()-shaped record. :)
declare %private function t:geonames-place() as map(*) {
    map {
        "id": "3117735",
        "name": "Madrid",
        "country": "Spain",
        "region": "Madrid",
        "note": "capital of a political entity",
        "fcl": "P",
        "fcode": "PPLC",
        "lat": "40.4165",
        "lng": "-3.70256",
        "link": "https://www.geonames.org/3117735",
        "links": array {
            "https://www.geonames.org/3117735",
            "https://en.wikipedia.org/wiki/Madrid"
        },
        "source": "geonames.org"
    }
};

(:~ What a generic ReconciliationService.getRecord() hands over: /extend values only. :)
declare %private function t:reconcile-place() as map(*) {
    map {
        "id": "kbga-places-233",
        "name": "Bern (Kanton)",
        "note": "Kanton in der Schweiz",
        "geo": "46.94797, 7.44745",
        "type": "P.CANT",
        "wikidata": "https://www.wikidata.org/entity/Q12146",
        "source": "Reconciliation"
    }
};

declare %test:assertEquals("gnd-118540238") function t:id-is-the-register-id() {
    let $r := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return string($r/@xml:id)
};

declare %test:assertEquals("Goethe, Johann Wolfgang von") function t:person-keeps-its-name() {
    let $r := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return string($r/tei:persName[@type = "main"])
};

declare %test:assertEquals("M") function t:person-gender-is-normalized() {
    let $r := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return string($r/tei:gender/@value)
};

declare %test:assertEquals("GND") function t:person-records-its-source() {
    let $r := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return string($r/@source)
};

declare %test:assertExists function t:person-records-when-it-was-synced() {
    let $r := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return $r/@synced
};

declare %test:assertEquals("https://d-nb.info/gnd/118540238") function t:person-stores-the-gnd-uri-as-idno() {
    let $r := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return string($r/tei:idno[@type = "GND"])
};

declare %test:assertEquals(
    "https://d-nb.info/gnd/118540238",
    "https://d-nb.info/gnd/118540238",
    "https://d-nb.info/gnd/118540238"
) function t:gnd-value-is-accepted-as-uri-bare-number-and-local-convention() {
    let $data := map { "name": "Test" }
    return (
        (: full URI :)
        string(rapi:create-record("person", "gnd-1", map:put($data, "gnd", $t:GND-URI))/tei:idno[@type = "GND"]),
        (: bare number :)
        string(rapi:create-record("person", "gnd-1", map:put($data, "gnd", "118540238"))/tei:idno[@type = "GND"]),
        (: the local "gnd-<id>" convention used by the demo data :)
        string(rapi:create-record("person", "gnd-1", map:put($data, "gnd", "gnd-118540238"))/tei:idno[@type = "GND"])
    )
};

declare %test:assertEmpty function t:person-copy-of-unknown-id-has-no-empty-idno() {
    let $r := rapi:create-record("person", "kbga-actors-1", map { "name": "Someone", "source": "local" })
    return $r/tei:idno[@type = "GND"]
};

declare %test:assertEquals("P.PPLC") function t:geonames-place-keeps-fcl-fcode-type() {
    let $r := rapi:create-record("place", "geo-3117735", t:geonames-place())
    return string($r/@type)
};

declare %test:assertEquals("https://www.geonames.org/3117735") function t:geonames-place-links-to-geonames() {
    let $r := rapi:create-record("place", "geo-3117735", t:geonames-place())
    return string($r/tei:ptr[@type = "geonames"]/@target)
};

declare %test:assertEquals("40.4165 -3.70256") function t:geonames-place-keeps-coordinates() {
    let $r := rapi:create-record("place", "geo-3117735", t:geonames-place())
    return string($r/tei:location/tei:geo)
};

(:~ The corruption case: a match from a service that is not GeoNames has no fcl/fcode/links. :)
declare %test:assertEmpty function t:non-geonames-place-has-no-bogus-type() {
    let $r := rapi:create-record("place", "kbga-places-233", t:reconcile-place())
    return $r/@type
};

declare %test:assertEmpty function t:non-geonames-place-has-no-empty-geonames-ptr() {
    let $r := rapi:create-record("place", "kbga-places-233", t:reconcile-place())
    return $r/tei:ptr[not(normalize-space(@target))]
};

declare %test:assertEquals("Bern (Kanton)") function t:non-geonames-place-is-not-nameless() {
    let $r := rapi:create-record("place", "kbga-places-233", t:reconcile-place())
    return string($r/tei:placeName[@type = "main"])
};

(:~ Any other identifier the connector offered is preserved, as TEI, for later editing. :)
declare %test:assertEquals("https://www.wikidata.org/entity/Q12146") function t:extra-uri-becomes-ptr() {
    let $r := rapi:create-record("place", "kbga-places-233", t:reconcile-place())
    return string($r/tei:ptr[@type = "wikidata"]/@target)
};

declare %test:assertEquals("Q12146") function t:extra-scalar-becomes-idno() {
    let $r := rapi:create-record("place", "kbga-places-233", map {
        "name": "Bern", "wikidataId": "Q12146"
    })
    return string($r/tei:idno[@type = "wikidataId"])
};

declare %test:assertEmpty function t:structural-keys-do-not-become-identifiers() {
    let $r := rapi:create-record("place", "kbga-places-233", t:reconcile-place())
    return $r/tei:idno[@type = ("name", "source", "note", "link", "geo", "type")]
};

declare %test:assertEquals("https://www.geonames.org/3117735") function t:entry-link-takes-the-first-target-only() {
    let $place :=
        <place xmlns="http://www.tei-c.org/ns/1.0" xml:id="geo-3117735">
            <ptr type="geonames" target="https://www.geonames.org/3117735"/>
            <ptr type="info" target="https://en.wikipedia.org/wiki/Madrid"/>
        </place>
    return rapi:entry-link($place)
};

declare %test:assertEmpty function t:entry-link-is-empty-without-ptr() {
    rapi:entry-link(<place xmlns="http://www.tei-c.org/ns/1.0" xml:id="x"><placeName>X</placeName></place>)
};

(:~ A GND-derived link is only a *fallback*: entries copied from lobid/GND carry the id in
 : <idno type="GND"> (and a gnd-... xml:id for the demo's older data) but no <ptr>, so without
 : this their candidate would claim to have no external link at all - while the very same
 : record reports one through the reconcile profile's "link"/"gnd" extend properties. Both
 : sides must agree, because the annotation editor's `link=link` mapping reads the candidate's
 : link and the register view reads the extend property. :)
declare %test:assertEquals("https://d-nb.info/gnd/137224435") function t:entry-link-falls-back-to-a-gnd-idno() {
    rapi:entry-link(
        <person xmlns="http://www.tei-c.org/ns/1.0" xml:id="gnd-137224435">
            <persName type="main">Sailer, Hieronymus</persName>
            <idno type="GND">https://d-nb.info/gnd/137224435</idno>
        </person>
    )
};

declare %test:assertEquals("https://d-nb.info/gnd/118540238") function t:entry-link-falls-back-to-a-gnd-xml-id() {
    rapi:entry-link(
        <person xmlns="http://www.tei-c.org/ns/1.0" xml:id="gnd-118540238">
            <persName type="main">Goethe, Johann Wolfgang von</persName>
        </person>
    )
};

declare %test:assertEquals("https://www.geonames.org/3117735") function t:entry-link-prefers-a-stored-ptr-over-a-gnd-id() {
    rapi:entry-link(
        <place xmlns="http://www.tei-c.org/ns/1.0" xml:id="gnd-4211173-0">
            <placeName type="main">Weimar</placeName>
            <ptr type="geonames" target="https://www.geonames.org/3117735"/>
        </place>
    )
};
