xquery version "3.1";

(:~
 : XQSuite tests for the *roundtrip* properties of the local-register snapshot:
 : the same authority record must always produce the same entry, and that entry must
 : survive being serialized, stored and read back unchanged.
 :
 : Why this matters (see annotations.xml, "What is copied into a local register entry"):
 : the document stores only the entity's identity; the prose is resolved from the local
 : entry when it exists. If building the entry were not deterministic, two selections of
 : the same match would store different prose, and an entry that has been saved and
 : re-read would no longer be deep-equal to what rapi:create-record would produce now -
 : exactly the kind of drift a "load, save, reload" roundtrip must rule out.
 :
 : These are pure, in-memory tests: they never touch the register collection (writing
 : there needs request/update semantics and is covered over HTTP by
 : test/cypress/e2e/api/roundtrip.cy.js).
 :
 : Run ad-hoc:
 :   import module namespace t="http://teipublisher.com/api/registers/roundtrip/test"
 :     at "xmldb:exist:///db/apps/<abbrev>/test/xqsuite/registers-roundtrip.xqm";
 :   test:suite(util:list-functions("http://teipublisher.com/api/registers/roundtrip/test"))
 :)
module namespace t = "http://teipublisher.com/api/registers/roundtrip/test";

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

declare %test:assertTrue function t:person-snapshot-is-deterministic() {
    deep-equal(
        rapi:create-record("person", "gnd-118540238", t:gnd-person()),
        rapi:create-record("person", "gnd-118540238", t:gnd-person())
    )
};

declare %test:assertTrue function t:place-snapshot-is-deterministic() {
    deep-equal(
        rapi:create-record("place", "geo-3117735", t:geonames-place()),
        rapi:create-record("place", "geo-3117735", t:geonames-place())
    )
};

(:~ XQuery maps are unordered, so nothing in the snapshot may depend on key order:
 : the identifier elements are explicitly sorted by @type, everything else is written
 : in a fixed sequence. Two maps with the same entries but a different insertion order
 : must still produce identical entries.
 :)
declare %test:assertTrue function t:snapshot-does-not-depend-on-map-key-order() {
    let $first := map:merge(
        (
            map:entry("name", "Bern"),
            map:entry("wikidata", "https://www.wikidata.org/entity/Q12146"),
            map:entry("geonames", "https://www.geonames.org/2657896"),
            map:entry("note", "Kanton in der Schweiz"),
            map:entry("source", "Reconciliation")
        ),
        map { "duplicates": "use-last" }
    )
    let $second := map:merge(
        (
            map:entry("source", "Reconciliation"),
            map:entry("note", "Kanton in der Schweiz"),
            map:entry("geonames", "https://www.geonames.org/2657896"),
            map:entry("wikidata", "https://www.wikidata.org/entity/Q12146"),
            map:entry("name", "Bern")
        ),
        map { "duplicates": "use-last" }
    )
    return deep-equal(
        rapi:create-record("place", "kbga-places-233", $first),
        rapi:create-record("place", "kbga-places-233", $second)
    )
};

(:~ What a save/reload cycle does to an entry: serialize() and parse-xml() must not
 : change the data model, or "reloading the register gives the same entry" would be
 : false even though nothing was edited.
 :)
declare %test:assertTrue function t:person-snapshot-survives-serialize-parse() {
    let $record := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    let $roundtripped := parse-xml(serialize($record))/*
    return deep-equal($record, $roundtripped)
};

declare %test:assertTrue function t:place-snapshot-survives-serialize-parse() {
    let $record := rapi:create-record("place", "geo-3117735", t:geonames-place())
    let $roundtripped := parse-xml(serialize($record))/*
    return deep-equal($record, $roundtripped)
};

(:~ The match's own URL is what ends up in @link and in the register search results;
 : it has to be the same before and after a save/reload.
 :)
declare %test:assertEquals(
    "https://www.geonames.org/3117735",
    "https://www.geonames.org/3117735"
) function t:entry-link-is-stable-across-a-roundtrip() {
    let $record := rapi:create-record("place", "geo-3117735", t:geonames-place())
    let $reloaded := parse-xml(serialize($record))/*
    return (rapi:entry-link($record), rapi:entry-link($reloaded))
};

(:~ A GND-derived link must survive too, and must not change if the copy is rebuilt
 : from the same connector record.
 :)
declare %test:assertTrue function t:gnd-link-is-stable-across-a-roundtrip() {
    let $record := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    let $reloaded := parse-xml(serialize($record))/*
    let $rebuilt := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return (
        rapi:entry-link($record) eq $t:GND-URI
        and rapi:entry-link($reloaded) eq $t:GND-URI
        and rapi:entry-link($rebuilt) eq $t:GND-URI
    )
};

(:~ Known wart, pinned so it cannot change silently: a person snapshot always carries two
 : persName elements (type="main" and type="sort"), and rapi:local-search-strings() returns
 : one string per element - so a register search result for such a person reports its label
 : twice. Harmless (the client only displays the first), tracked in TODO.md.
 :)
declare %test:assertEquals(2) function t:local-search-strings-repeats-a-persons-label() {
    let $record := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    return count(rapi:local-search-strings("person", $record))
};

(:~ The note is the one piece of prose a human edits after the copy; it must be present
 : and unchanged by a roundtrip, or the register would silently lose it on reload.
 :)
declare %test:assertEquals("deutscher Dichter") function t:note-survives-a-roundtrip() {
    let $record := rapi:create-record("person", "gnd-118540238", t:gnd-person())
    let $reloaded := parse-xml(serialize($record))/*
    return string($reloaded/tei:note[@type = "bio"])
};
