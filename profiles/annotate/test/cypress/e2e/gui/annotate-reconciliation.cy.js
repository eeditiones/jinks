// GUI test: reconciling an entity from inside the web annotation editor, against this
// profile's own /api/reconcile endpoint.
//
// Scope: covers the "click an already-tagged entity -> edit -> the reconciliation
// search fires against our endpoint -> a real candidate is shown -> selecting it links
// the entity" click path. This flow, wired up correctly, once queried
// https://api.metagrid.ch/ instead of localhost -- root cause: tei-publisher-components'
// createConnectors() silently falls back to the unrelated Metagrid connector for ANY
// unrecognized `connector` attribute value (a typo like connector="Reconciliation"
// instead of the exact "ReconciliationService" would trigger this, with no error).
// These tests are a regression guard against exactly that: they assert the actual
// request URL, not just "some request happened".
//
// NOT covered here: tagging a brand-new entity by selecting raw, previously-untagged
// text in the document. That flow drives the browser's native Selection API inside a
// Shadow DOM (pb-view-annotate debounces `selectionchange`/`mouseup` and tracks
// selection state manually -- see pb-view-annotate.js's _selectionChanged), which
// Cypress has no first-class command for; it would need low-level
// cy.window().its('...').invoke('getSelection')-style scripting and is meaningfully
// more fragile than the click-to-edit flow tested here. Worth a follow-up if the
// "create new annotation" path specifically needs coverage.
//
// Uses real demo data (the Karl Barth sermon 27004.xml, "Thurneysen" persName, entity
// id kbga-actors-403) rather than a synthetic fixture -- demo-data is a required
// `extends` for any app running these tests, so this is stable, not incidental
// live-app state, matching the convention already used by this profile's own API tests
// (reconcile.cy.js's Goethe/Dantiscus examples).

// baseUrl is an absolute URL; the XQuery side needs the database path of the same app (a
// hardcoded /db/apps/tp-reconc would silently address nothing in another generated app).
// Module scope: several describe blocks below run XQuery against the app's collection.
const appRoot = new URL(Cypress.config('baseUrl')).pathname.replace('/exist/apps/', '/db/apps/');
const restRoot = new URL(Cypress.config('baseUrl')).origin + '/exist/rest/db';

// Direct XQuery, run as the same `tei` user the rest of the spec logs in as.
const xquery = (code) =>
  cy.request({
    method: 'POST',
    url: restRoot,
    auth: { username: 'tei', password: 'simple' },
    headers: { 'Content-Type': 'application/xml' },
    body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${code}]]></text></query>`,
  });

// Selecting a match from an authority which is not the local register copies its record into the
// register (Custom.select), which changes what later searches and ranking tests see. Remove the
// entry a test created again, as the roundtrip GUI spec does for its own copy.
const removeRegisterEntry = (id) =>
  xquery(`
    declare namespace tei = "http://www.tei-c.org/ns/1.0";
    let $persons := doc("${appRoot}/data/registers/persons.xml")
    return
      if ($persons//tei:person[@xml:id = "${id}"]) then
        (update delete $persons//tei:person[@xml:id = "${id}"], "deleted")
      else "absent"
  `).its('status').should('eq', 200);

describe('Web annotation editor: reconciling an entity against our own endpoint', () => {
  const docPath = 'sermons/27004.xml';
  const annotateUrl = `/${docPath}?template=annotate-tei.html&odd=annotations&view=single`;
  const auth = { username: 'tei', password: 'simple' };

  before(() => {
    // Read-only guard that the "person" authority is wired to our own ReconciliationService
    // connector (nested inside Custom, per the shipped annotate-tei.html - see the profile
    // source's own authority-config template) and that the app runs the id+label convention.
    //
    // Which output attribute a match's properties land in is decided by the connectors' `fields`
    // mapping (see tei-publisher-components' Registry.buildProperties/parseFieldsConfig), declared
    // per connector in that template and used exactly as written *there*: the identity pair is not
    // repeated in it, pb-authority-lookup receives `key`/`label` from config.json instead and each
    // connector appends the pair itself (Registry.effectiveFields). So the guard asserts the page
    // carries that pair and that the person connector asks for the extras this spec then checks
    // for in the form (name, id, /extend-fetched GND identifier, authority link).
    //
    // Asserted on the *rendered* page, not the stored template: templates keep their [[ ... ]]
    // interpolations on disk and are expanded per request.
    //
    // Note: the *editable page* (templates/pages/annotate.html) has no pb-authority elements of
    // its own - it's a base template extended by templates/pages/annotate-tei.html (requested
    // via ?template=annotate-tei.html, not annotate.html - see annotateUrl below), which is
    // where authority-config actually lives.
    xquery(
      `let $config := parse-json(util:binary-to-string(util:binary-doc("${appRoot}/context.json")))
       return $config?features?annotate?configs?tei?key`,
    )
      .its('body')
      .then((key) => {
        expect(String(key).trim(), 'the app configures one of the two known id attributes').to.be.oneOf([
          'key',
          'ref',
        ]);
        return cy.request({ url: annotateUrl, auth }).then(({ body }) => {
          const doc = new DOMParser().parseFromString(String(body), 'text/html');
          const person = doc.querySelector('pb-authority[name="person"]');
          expect(person, 'the person connector is present on the rendered page').to.not.be.null;
          const lookup = doc.querySelector('pb-authority-lookup');
          expect(lookup, 'pb-authority-lookup is present on the rendered page').to.not.be.null;
          expect(lookup.getAttribute('key'), 'the lookup gets the configured id attribute').to.eq(
            String(key).trim(),
          );
          // These tests document the id+label convention (id -> @ref, label -> @key, plus @link
          // and the GND id); an app left on the legacy default writes the id alone and has no
          // label attribute, so it is a different (equally valid) configuration.
          expect(
            lookup.getAttribute('label'),
            'the lookup derives a label attribute - this spec needs the id+label convention, ' +
              'see docker/app-config.json (features.annotate.configs.tei.key = "ref")',
          ).to.not.be.empty;
          const fields = person.getAttribute('fields') || '';
          expect(fields, 'the mapping writes the authority link').to.include('link=link');
          expect(fields, 'the mapping writes the GND id').to.include('gnd=extend:gnd');
          expect(
            fields,
            'the mapping records which authority a match came from',
          ).to.include('source=connector');
          // The identity pair comes from the lookup, not from a literal mapping - otherwise the
          // connector could disagree with the editor and the server module.
          expect(fields, 'the mapping leaves the id to the lookup').to.not.include('=id');
        });
      });
  });

  it('editing a tagged person entity queries this app\'s own /api/reconcile, not an external service', () => {
    cy.intercept('**/api/reconcile**').as('reconcile');

    cy.visit(annotateUrl, { auth });
    cy.wait(3000); // let pb-view-annotate finish its initial render before interacting
    cy.get('.annotation.authority').contains('Thurneysen').scrollIntoView().click({ force: true });
    cy.wait(500); // Tippy.js popup mount
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });

    cy.wait('@reconcile').then((interception) => {
      // The actual regression this guards: a misconfigured/unrecognized connector
      // name silently falls back to https://api.metagrid.ch/ with no error.
      expect(interception.request.url).to.match(/^http:\/\/localhost:8080\/exist\/apps\/tp-reconc\/api\/reconcile/);
      expect(interception.request.url).not.to.include('metagrid');
      expect(interception.response.statusCode).to.eq(200);
      // The connector's own query-id counter (q1, q2, ...) isn't stable across runs
      // (it can fire more than one debounced query while the search field is
      // pre-filled), so read whichever single query key the response actually used
      // rather than assuming "q1".
      const [query] = Object.values(interception.response.body || {});
      const candidates = query?.result || [];
      if (candidates.length === 0) {
        // an early, still-empty-query debounce tick can legitimately return zero
        // candidates; the UI-level assertion below is the real check that a usable
        // result eventually renders.
        return;
      }
      expect(candidates[0].id).to.eq('kbga-actors-403');
      expect(candidates[0].name).to.include('Thurneysen');
    });

    // The candidate list renders inside the popup's scrollable .info container (capped
    // at max-height so a long entity preview doesn't blow up the page - see annotate.css)
    // below whatever detail content the earlier click-to-view popup already rendered, so
    // it can start out below the fold. scrollIntoView() first, same as every other
    // candidate-list interaction in this file, rather than asserting visibility in place.
    cy.contains('Thurneysen, Eduard (1888-1974)').scrollIntoView().should('be.visible');
  });

  it('selecting the returned candidate links the entity to that candidate\'s id', () => {
    cy.intercept('**/api/reconcile**').as('reconcile');

    cy.visit(annotateUrl, { auth });
    cy.wait(3000);
    cy.get('.annotation.authority').contains('Thurneysen').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait('@reconcile');

    // Select via the dedicated "link to" button, not the candidate's label text: when
    // the service's manifest resolves a view URL for the candidate, the label is ALSO
    // wrapped in its own <a href> (opens the entity's view page in a new tab) --
    // cy.contains(label).click() is ambiguous between the two and can hit the link
    // instead of actually selecting the candidate. The button carries a stable
    // title="link to" regardless of whether a view link is present.
    cy.contains('li', 'Thurneysen, Eduard (1888-1974)').find('button[title="link to"]').click({ force: true });
    cy.wait(1000); // selecting a candidate triggers a save round-trip (annotations/occurrences)

    // The "Annotation Details" panel shows the linked entity's id inside an <input>
    // value, not as plain text content -- cy.contains() only matches rendered text
    // nodes, so check input values directly instead.
    cy.get('input').should(($inputs) => {
      const values = [...$inputs].map((el) => el.value);
      expect(values, 'input values on the page').to.include('kbga-actors-403');
    });
    // Provenance: the mapping asks for the authority which produced the match
    // (`source=connector`), which for a hit from the wrapper's own register resolves to
    // `register_<name>` - here "register_person", the register whose entries those are (prefixed
    // so a local hit is never confused with an external authority of the same name).
    cy.get('input[name="source"]').should('have.value', 'register_person');
  });
});

// Regression coverage for the general field-mapping mechanism (see
// tei-publisher-components' Registry.buildProperties/parseFieldsConfig): an admin
// can configure, via the `fields` attribute set
// on the person authority in annotate-tei.html (see this file's own before() hook
// above), which of a match's fields end up in which output attribute, instead of
// only ever the id going to a single reference/key attribute. Uses a different demo
// entity than the tests above ("Sailer, Hieronymus" / gnd-137224435, in
// demo/CIDTC-3823-cortez.xml) specifically because it has a real, non-empty GND
// identifier available via /extend, letting this test also exercise the
// `extend:propertyId` field source end-to-end, not just id/label.
describe('Web annotation editor: mapping a match\'s fields to output attributes', () => {
  const annotateUrl = '/demo/CIDTC-3823-cortez.xml?template=annotate-tei.html&odd=annotations&view=single';
  const auth = { username: 'tei', password: 'simple' };

  it('writes the escaped name, id, and an /extend-fetched property to three separate attributes', () => {
    cy.visit(annotateUrl, { auth });
    cy.wait(4000);
    cy.get('.annotation.authority').contains('Ger').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(1000);

    // The pencil-click auto-fills the search box with the clicked span's own visible
    // text ("Gerónimo Sailer", given-name-first), which genuinely doesn't score a
    // match against this entity's "Sailer, Hieronymus" (surname-first) label via
    // either /suggest/entity or the full /reconcile endpoint -- confirmed directly
    // against both endpoints, not a bug in this test. Type an explicit search term
    // that does match instead of relying on the auto-filled one.
    cy.get('pb-authority-lookup').shadow().find('input#query').clear().type('Sailer');
    cy.wait(1500);
    cy.contains('li', 'Sailer, Hieronymus').find('button[title="link to"]').click({ force: true });
    cy.wait(1500);

    cy.get('input[name="key"]').should('have.value', 'Sailer-Hieronymus');
    cy.get('input[name="ref"]').should('have.value', 'gnd-137224435');
    // "gnd" is populated via a live round-trip to lobid.org (GND.fetchExtend ->
    // getRecord), not from data the candidate list already had - give it more room
    // than the default 4s retry window before treating a slow lobid.org response as
    // a real failure.
    cy.get('input[name="gnd"]', { timeout: 12000 }).should('have.value', 'https://d-nb.info/gnd/137224435');
    // "link" is read straight off the candidate item now (no /extend round trip needed) - for
    // a GND match that is the lobid/d-nb URI of the record.
    cy.get('input[name="link"]').should('have.value', 'https://d-nb.info/gnd/137224435');
    // Which authority answered is recorded too (`source=connector`) — but note this demo's local
    // register already holds a copy of gnd-137224435 ("Sailer, Hieronymus"), and a local hit wins
    // over the identical id from GND (Custom.query dedups by id, local first). So the truthful
    // provenance here is the register the match actually came from, not the GND connector which
    // also knows that id.
    cy.get('input[name="source"]').should('have.value', 'register_person');
  });

  it('records a GND match as gnd, not as the wrapper\'s register', () => {
    // "Goethe" is answered by several connectors at once (the local register has its own copy of
    // the poet, the reconciliation service matches the same actors register, and lobid.org knows
    // many more people of that name), so pick a candidate whose badge says GND explicitly rather
    // than relying on the order of the list. Whichever GND person that is, the recorded
    // provenance must be that connector's own token - its `prefix` ("gnd") - not the wrapper's
    // register name and not the display-oriented "GND".
    cy.visit(annotateUrl, { auth });
    cy.wait(4000);
    cy.get('.annotation.authority').contains('Ger').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(1000);

    cy.get('pb-authority-lookup').shadow().find('input#query').clear().type('Goethe');
    cy.wait(2500);
    cy.get('pb-authority-lookup')
      .shadow()
      .find('li')
      .filter((index, li) => {
        const badge = li.querySelector('span.source');
        return badge && badge.textContent.trim() === 'GND';
      })
      .first()
      .find('button[title="link to"]')
      .click({ force: true });
    cy.wait(2000);

    let createdId;
    cy.get('input[name="ref"]')
      .should(($input) => {
        expect($input.val(), 'a GND candidate id').to.match(/^gnd-/);
      })
      .invoke('val')
      .then((id) => {
        createdId = id;
      });
    cy.get('input[name="source"]').should('have.value', 'gnd');

    // The register copy this selection created must not outlive the test: it would enter the
    // candidate ranking of every later search (and of the reconciliation API specs) as a person
    // of that name - confirmed by exactly that failure when this cleanup was missing.
    cy.then(() => removeRegisterEntry(createdId));
  });

  it('does not leave identifiers of a previously selected match behind', () => {
    // A `fields` mapping only writes the targets it actually resolved for the *current*
    // candidate, so without an explicit reset the form would silently keep whatever the
    // previously selected match put there - invisible, because `key`/`gnd`/`link` are hidden
    // inputs, until the leftovers end up in the document (observed live as brand-new
    // annotations inheriting key="Madrid" / key="Sailer-Hieronymus").
    //
    // Driven through the same `pb-authority-select` event the connectors emit (see
    // annotations.js' authoritySelected) rather than through two real searches: with autoSave
    // on, every kind-to-document selection closes the lookup panel and reloads the form from
    // the document, so two real selections can never share one form session. The end-to-end
    // selection path itself is covered by the (GND-style) test above.
    cy.visit(annotateUrl, { auth });
    cy.wait(4000);
    cy.get('.annotation.authority').contains('Ger').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(1000);

    cy.window().then((win) => {
      win.pbEvents.emit('pb-authority-select', 'transcription', {
        properties: {
          key: 'Erster-Treffer',
          ref: 'gnd-137224435',
          gnd: 'https://d-nb.info/gnd/137224435',
          link: 'https://d-nb.info/gnd/137224435',
        },
      });
    });
    cy.get('input[name="gnd"]').should('have.value', 'https://d-nb.info/gnd/137224435');
    cy.get('input[name="link"]').should('have.value', 'https://d-nb.info/gnd/137224435');

    // Same form session, a match with no GND id and no external link.
    cy.window().then((win) => {
      win.pbEvents.emit('pb-authority-select', 'transcription', {
        properties: { key: 'Zweiter-Treffer', ref: 'kbga-actors-27' },
      });
    });
    cy.get('input[name="key"]').should('have.value', 'Zweiter-Treffer');
    cy.get('input[name="ref"]').should('have.value', 'kbga-actors-27');
    cy.get('input[name="gnd"]').should('have.value', '');
    cy.get('input[name="link"]').should('have.value', '');
  });
});

// Confirms field-mapping (and the matching keyMap entry needed for the click-to-view detail
// popup, see the describe block below) is not person-only: the mechanism itself lives entirely
// in Registry.buildProperties (tei-publisher-components), shared by every connector including
// "Custom" (which "place"/"organization"/"work" use, wrapping the local register plus a
// GND/GeoNames fallback) - only the demo's own annotate-tei.html config decided which types
// actually turn it on. Uses "place" specifically because it has real, searchable local register
// data (unlike organization/work, which have none in this demo) - same mechanism though, so this
// stands in for all three.
describe('Web annotation editor: field-mapping and detail popups work for types other than person', () => {
  const annotateUrl = '/demo/CIDTC-3823-cortez.xml?template=annotate-tei.html&odd=annotations&view=single';
  const auth = { username: 'tei', password: 'simple' };

  it('writes the escaped name, id, and an /extend-fetched GeoNames link to three separate attributes for a "place" match', () => {
    cy.visit(annotateUrl, { auth });
    cy.wait(4000);
    // "Castilla" (unlike "México", which is also a substring of a second, separately
    // annotated "gran ciudad de México" span in this same document) appears exactly once,
    // so cy.contains() can't ambiguously match the wrong occurrence.
    cy.get('.annotation.authority').contains('Castilla').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(1000);

    cy.get('pb-authority-lookup').shadow().find('input#query').clear().type('Madrid');
    cy.wait(1500);
    cy.contains('li', 'Madrid').find('button[title="link to"]').click({ force: true });
    // extend:link resolves via a real, live GeoNames.fetchExtend() call (geonameId 3117735 is a
    // genuine GeoNames id, not just a local-register convention), so give it more time than the
    // plain save round-trip alone would need.
    cy.wait(3000);

    cy.get('input[name="key"]').should('have.value', 'Madrid');
    cy.get('input[name="ref"]').should('have.value', 'geo-3117735');
    cy.get('input[name="link"]').should('have.value', 'https://www.geonames.org/3117735');
  });

  // Sets up the linked state directly via XQuery rather than depending on the search-and-select
  // test above having actually persisted its selection to the document -- Cypress's forced-click
  // selection flow reliably updates the *form*, but does not reliably persist to the saved
  // document for a re-selection of an already-annotated span, for any type including "person"
  // (a real, unforced user interaction does persist correctly, so this looks like a Cypress
  // force-click limitation, not a product bug). That's orthogonal to what this specific test
  // needs to check, which is only whether the detail popup correctly reads @ref once it's set.
  it('the detail popup for a "place" linked via @ref shows the real preview, not "Entity not found"', () => {
    const xq = `
      declare namespace tei="http://www.tei-c.org/ns/1.0";
      let $p := doc("${appRoot}/data/demo/CIDTC-3823-cortez.xml")//tei:placeName[contains(., "Castilla")][1]
      return (
        update insert attribute ref { "geo-3117735" } into $p,
        update value $p/@key with "Madrid",
        "done"
      )
    `;
    cy.request({
      method: 'POST',
      url: restRoot,
      auth,
      headers: { 'Content-Type': 'application/xml' },
      body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${xq}]]></text></query>`,
    }).its('status').should('eq', 200);

    cy.visit(annotateUrl, { auth });
    cy.wait(4000);
    cy.get('.annotation.authority').contains('Castilla').scrollIntoView().click({ force: true });
    cy.wait(1000);

    cy.get('.info').should(($info) => {
      const text = $info.text();
      expect(text, 'detail popup content').not.to.include('not found');
      expect(text, 'detail popup content').to.include('Madrid');
    });
  });
});

// Regression coverage: with a mapping that writes the label into @key and the id into @ref in
// effect (see the describe block above), clicking on an already-linked entity to view its
// read-only detail popup showed "Entity not found" instead of the entity's actual
// preview/properties. Root cause: pb-view-annotate's own detail-lookup reads the id from the
// attribute configured for it (default "key", i.e. persName/@key) - correct under the OLD
// single-attribute convention where @key held the id, but @key now holds the *label* under the
// id+label convention, with the id in @ref instead. Fixed by configuring that attribute once
// (features.annotate.configs.tei.key, passed to <pb-view-annotate key="..."> in annotate.html)
// instead of the per-type key-map this app used to carry; pb-view-annotate.js's own
// getKey(type) reads it. (A related, deeper gap - entities that predate any configuration and
// only ever had @key, never @ref - is covered separately by pb-view-annotate's getId()
// fallback, exercised by the "Thurneysen" tests in the first describe block above.) Sets up the
// linked state directly via XQuery against an existing, pristine persName ("Peter",
// kbga-actors-27) so this test is self-contained rather than depending on hand-created
// state that doesn't survive a clean app regeneration.
describe('Web annotation editor: viewing an already-linked entity\'s detail popup', () => {
  const annotateUrl = '/sermons/27003.xml?template=annotate-tei.html&odd=annotations&view=single';
  const auth = { username: 'tei', password: 'simple' };

  before(() => {
    const xq = `
      declare namespace tei="http://www.tei-c.org/ns/1.0";
      let $p := doc("${appRoot}/data/sermons/27003.xml")//tei:persName[@key = "kbga-actors-27"][1]
      return (
        if ($p/@ref) then () else update insert attribute ref { "kbga-actors-27" } into $p,
        update value $p/@key with "Barth-Peter",
        "done"
      )
    `;
    cy.request({
      method: 'POST',
      url: restRoot,
      auth,
      headers: { 'Content-Type': 'application/xml' },
      body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${xq}]]></text></query>`,
    }).its('status').should('eq', 200);
  });

  it('shows the entity\'s real preview, not "Entity not found"', () => {
    cy.visit(annotateUrl, { auth });
    cy.wait(4000);
    cy.get('.annotation.authority').contains('Peter').scrollIntoView().click({ force: true });
    cy.wait(1000);

    cy.get('.info').should(($info) => {
      const text = $info.text();
      expect(text, 'detail popup content').not.to.include('not found');
      expect(text, 'detail popup content').to.include('Barth');
    });
  });
});

// Custom.query() federates the local register *and* the nested connectors. For "person" one of
// those connectors is this app's own reconciliation service, whose entities are literally the
// same register entries the local search returns - so the same id can come back twice. Dedup is
// by id (custom.js), and only works if the ids really are comparable (the local search's bare
// xml:id vs. the reconciliation service's unprefixed candidate id) - a prefixed connector would
// sidestep it and show every local person twice.
describe('Web annotation editor: local register entries appear exactly once in the candidate list', () => {
  const annotateUrl = '/sermons/27004.xml?template=annotate-tei.html&odd=annotations&view=single';
  const auth = { username: 'tei', password: 'simple' };

  it('lists the matched local person once, not once per connector that can answer for it', () => {
    cy.visit(annotateUrl, { auth });
    cy.wait(3000);
    cy.get('.annotation.authority').contains('Thurneysen').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(2000);

    // The local register entry's label is "Thurneysen, Eduard (1888-1974)" (dates in
    // parentheses); the GND connector's many other "Thurneysen, Eduard" entries are labelled
    // differently and are expected to stay in the list. So count only exact local-label hits:
    // two of them means the same register entry came back from both the local search and this
    // app's own reconciliation service (person type) without being deduplicated.
    cy.get('pb-authority-lookup').shadow().find('li').then(($items) => {
      const labels = [...$items].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
      const local = labels.filter((label) => label.startsWith('Thurneysen, Eduard (1888-1974)'));
      expect(local.length, `local-register candidates: ${JSON.stringify(local)}`).to.eq(1);
    });
  });
});
