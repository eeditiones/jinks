xquery version "3.1";

(:~
 : XQSuite unit tests for reconc:negotiate-accept and the negotiation-related constants in
 : reconcile-api.xql — the "Version Negotiation" rules from the 1.0-draft spec
 : (reconciliation-api/specs #78), and the matchType values this service implements
 : (reconciliation-api/specs #201).
 :
 : reconc:negotiate-accept is deliberately split out of reconc:negotiate (which only reads the
 : request's Accept header and ?version= parameter and hands them to it), so every rule below can
 : be exercised without an HTTP request. The wire-level behavior — actual Content-Type, Vary,
 : Link, Reconciliation-Version headers and the 406/422 status codes — is covered by
 : test/cypress/e2e/api/reconcile.cy.js instead.
 :
 : Run via `xst run` / eXide's test runner, or ad-hoc:
 :   import module namespace t="http://teipublisher.com/api/reconcile/negotiation/test" at "xmldb:exist:///db/apps/<abbrev>/test/xqsuite/reconcile-negotiation.xqm";
 :   test:suite(util:list-functions("http://teipublisher.com/api/reconcile/negotiation/test"))
 :)
module namespace t = "http://teipublisher.com/api/reconcile/negotiation/test";

import module namespace reconc = "http://teipublisher.com/api/reconcile" at "../../modules/reconcile-api.xql";
import module namespace test = "http://exist-db.org/xquery/xqsuite" at "resource:org/exist/xquery/lib/xqsuite/xqsuite.xql";

(:~ The media type this service uses for each protocol variant. Kept explicit (rather than read
 : from $reconc:MEDIA-TYPES) so a test failure points at the spec's own naming, not at a changed
 : constant. v1 / v0.2 are the two the 1.0-draft spec's § "Version Negotiation" example implies;
 : 0.2 predates version negotiation and defines no media type of its own, so the same scheme is
 : applied to it. :)
declare
    %test:assertEquals(
        "1.0-draft", "application/reconciliation.v1+json", "false", 2,
        "1.0-draft", "application/reconciliation.v1+json", "true",
        "0.2", "application/reconciliation.v0.2+json", "true"
    )
function t:negotiate-accept-selects-the-version-named-by-accept() {
    let $none := reconc:negotiate-accept((), ())
    let $v1 := reconc:negotiate-accept("application/reconciliation.v1+json", ())
    let $v02 := reconc:negotiate-accept("application/reconciliation.v0.2+json", ())
    return (
        (: no Accept header at all: RFC 9110 makes this equivalent to */*, so the documented
         : default version wins, but the response may still be labelled with its variant. :)
        $none?version, $none?media-type, string($none?negotiated), count($none?acceptable?*),
        $v1?version, $v1?media-type, string($v1?negotiated),
        $v02?version, $v02?media-type, string($v02?negotiated)
    )
};

(:~ q-factors decide between two acceptable variants, not the order they appear in. :)
declare
    %test:assertEquals("1.0-draft", "0.2")
function t:negotiate-accept-honors-q-factors() {
    (
        reconc:negotiate-accept(
            "application/reconciliation.v0.2+json;q=0.5, application/reconciliation.v1+json;q=0.9", ()
        )?version,
        reconc:negotiate-accept(
            "application/reconciliation.v1+json;q=0.5, application/reconciliation.v0.2+json;q=0.9", ()
        )?version
    )
};

(:~ Equal q-factors fall back to the client's order of preference (the first listed). :)
declare
    %test:assertEquals("0.2", "1.0-draft")
function t:negotiate-accept-equal-q-factors-prefer-the-first-listed() {
    (
        reconc:negotiate-accept(
            "application/reconciliation.v0.2+json, application/reconciliation.v1+json", ()
        )?version,
        reconc:negotiate-accept(
            "application/reconciliation.v1+json, application/reconciliation.v0.2+json", ()
        )?version
    )
};

(:~ The spec requires exact variant matching: v1 and v1.1 are different versions, so a client
 : asking only for v1.1 must get 406 rather than a v1 response. :)
declare
    %test:assertTrue
function t:negotiate-accept-rejects-an-unsupported-variant-rather-than-downgrading() {
    let $neg := reconc:negotiate-accept("application/reconciliation.v1.1+json", ())
    return exists($neg?not-acceptable)
};

(:~ ...but naming v1.1 *alongside* a supported variant is fine. :)
declare
    %test:assertEquals("1.0-draft")
function t:negotiate-accept-unsupported-variant-next-to-a-supported-one-is-ignored() {
    reconc:negotiate-accept(
        "application/reconciliation.v1.1+json, application/reconciliation.v1+json", ()
    )?version
};

(:~ q=0 means "not acceptable" (RFC 9110): a client that rejects both variants gets 406, not a
 : silently downgraded 200. :)
declare
    %test:assertTrue
function t:negotiate-accept-q-zero-rejection-is-not-acceptable() {
    let $neg := reconc:negotiate-accept(
        "application/reconciliation.v0.2+json;q=0, application/reconciliation.v1+json;q=0", ()
    )
    return exists($neg?not-acceptable)
};

(:~ ...unless plain JSON is still acceptable, in which case an application/json response is
 : produced instead of an error. :)
declare
    %test:assertEquals("1.0-draft", "application/json")
function t:negotiate-accept-q-zero-rejection-falls-back-to-plain-json() {
    let $neg := reconc:negotiate-accept(
        "application/reconciliation.v0.2+json;q=0, application/json", ()
    )
    return ($neg?version, $neg?media-type)
};

(:~ An explicit application/json request is served as exactly that, even though the default
 : version is still selected internally (it decides the manifest/extend shape). :)
declare
    %test:assertEquals("1.0-draft", "application/json", "false")
function t:negotiate-accept-plain-json-keeps-the-json-media-type() {
    let $neg := reconc:negotiate-accept("application/json", ())
    return ($neg?version, $neg?media-type, string($neg?negotiated))
};

(:~ A reconciliation-specific media type outranks a generic application/json entry, whichever
 : order they are listed in — the spec's "reconciliation-specific media types take precedence". :)
declare
    %test:assertEquals("0.2", "0.2")
function t:negotiate-accept-reconciliation-media-type-outranks-plain-json() {
    (
        reconc:negotiate-accept("application/json, application/reconciliation.v0.2+json;q=0.2", ())?version,
        reconc:negotiate-accept("application/reconciliation.v0.2+json;q=0.2, application/json", ())?version
    )
};

(:~ Before the Accept header was introduced this service selected 0.2 with a ?version= parameter;
 : that still works (the local 0.2 test bench and the documented manifest URL rely on it) and is
 : the fallback whenever no reconciliation media type is negotiated. :)
declare
    %test:assertEquals("0.2", "application/reconciliation.v0.2+json", "1.0-draft", "application/reconciliation.v1+json")
function t:negotiate-accept-version-parameter-still-selects-the-version() {
    let $v02 := reconc:negotiate-accept((), "0.2")
    let $v1 := reconc:negotiate-accept((), "1.0-draft")
    return ($v02?version, $v02?media-type, $v1?version, $v1?media-type)
};

(:~ An unrecognized ?version= value must not break anything: it falls back to the default. :)
declare
    %test:assertEquals("1.0-draft")
function t:negotiate-accept-unknown-version-parameter-falls-back-to-the-default() {
    reconc:negotiate-accept((), "0.9")?version
};

(:~ The Accept header is the more specific signal, so it wins over ?version=. :)
declare
    %test:assertEquals("1.0-draft")
function t:negotiate-accept-accept-header-overrides-the-version-parameter() {
    reconc:negotiate-accept("application/reconciliation.v1+json", "0.2")?version
};

(:~ "acceptable" lists every variant a *representation* may be labelled with: expanded from
 : wildcards and an absent header, and excluding q=0. Used by reconc:representation for bodies
 : whose version follows the request (the reconciliation batch shape) rather than Accept. :)
declare
    %test:assertEquals(
        "application/reconciliation.v0.2+json application/reconciliation.v1+json",
        "application/reconciliation.v0.2+json application/reconciliation.v1+json",
        "application/reconciliation.v1+json",
        "application/reconciliation.v0.2+json"
    )
function t:negotiate-accept-reports-which-variants-a-representation-may-use() {
    (
        string-join(reconc:negotiate-accept((), ())?acceptable?*, " "),
        string-join(reconc:negotiate-accept("*/*", ())?acceptable?*, " "),
        string-join(reconc:negotiate-accept("application/reconciliation.v1+json", ())?acceptable?*, " "),
        string-join(reconc:negotiate-accept("application/reconciliation.v0.2+json", ())?acceptable?*, " ")
    )
};

(:~ Spec (#201): services MUST support "name" conditions and MAY support "id"/"property";
 : any other value must be answered with 422. This service implements all three, so this test
 : pins the advertised/supported set — changing it is a deliberate, spec-relevant act. :)
declare
    %test:assertEquals("name", "id", "property")
function t:match-types-cover-the-specs-name-id-and-property() {
    $reconc:MATCH-TYPES
};
