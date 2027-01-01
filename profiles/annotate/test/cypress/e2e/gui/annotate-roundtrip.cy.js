// GUI roundtrip: what the editor writes into the document vs. what the local register
// entry is for.
//
// The annotate editor keeps two stores apart, and the whole point of that split is that
// neither of them depends on the other being in a particular state:
//
//   * the DOCUMENT stores the entity's identity only - the attributes written by the shipped
//     connectors' `fields` mapping (see annotate-tei.html): @ref (the id the annotation points
//     at), @key (the label, slugified), @link (the authority's own URL) and @source (the
//     authority it came from, see `source=connector`), plus whatever a nested connector's own
//     mapping adds for the properties only its authority has (@role for persons, from that
//     authority's own occupation/profession property). Values come from
//     the matched candidate at selection time and are never re-read from the register;
//   * the LOCAL REGISTER ENTRY stores prose for the register browsers plus the local id
//     namespace that lets @ref resolve inside the app.
//
// Consequences pinned here (the storage-level mirror of these tests lives in
// annotate/test/cypress/e2e/api/roundtrip.cy.js; see also annotations.xml, "What is copied
// into a local register entry"):
//
//   1. Selecting a reconciled match writes exactly the mapped attributes and nothing else;
//      reloading the annotated document shows the same annotation again.
//   2. While there is no local entry, the detail popup asks the authority. Once a local entry
//      exists, it uses that entry's prose and no longer asks the authority - and the document
//      does not gain any of that prose.
//   3. An id that neither the local register nor any authority knows degrades to "not found"
//      in the popup, again without touching the document.
//
// The GND record is the lobid fixture the reconciliation GUI spec already uses
// (fixtures/gnd-record.json); lobid is intercepted so the assertions do not depend on a live
// network. Prose edits are applied with XQuery because the register's own edit forms are
// covered by annotate-register-editor.cy.js - what matters here is that such an edit never
// reaches the document.

const docPath = 'sermons/roundtrip-gui.xml';
const annotateUrl = `/${docPath}?template=annotate-tei.html&odd=annotations&view=single`;
const documentUrl = `/api/document/${encodeURIComponent(docPath)}`;
const auth = { username: 'tei', password: 'simple' };

const GND_ID = 'gnd-118774352';
const GND_URI = 'https://d-nb.info/gnd/118774352';
const GND_NAME = 'Heyn, Piet';
const GND_KEY = 'Heyn-Piet';
const registerUrl = `/api/register/person/${GND_ID}`;
const lobidRecord = 'https://lobid.org/gnd/118774352.json';

// baseUrl is an absolute URL; the XQuery side needs the database path of the same app.
const appRoot = new URL(Cypress.config('baseUrl')).pathname.replace('/exist/apps/', '/db/apps/');
const restRoot = new URL(Cypress.config('baseUrl')).origin + '/exist/rest/db';

/** A one-paragraph document, optionally with an already-annotated persName. */
const fixture = (span = 'Piet Heyn') => `<TEI xmlns="http://www.tei-c.org/ns/1.0">
  <teiHeader>
    <fileDesc>
      <titleStmt><title>roundtrip gui probe</title></titleStmt>
      <publicationStmt><p>test fixture, deleted again in after()</p></publicationStmt>
      <sourceDesc><p>test fixture</p></sourceDesc>
    </fileDesc>
  </teiHeader>
  <text>
    <body>
      <p>${span} was a Dutch admiral.</p>
    </body>
  </text>
</TEI>`;

// Direct XQuery, run as the same `tei` user the rest of the spec logs in as: cy.request()
// caches basic-auth credentials per origin, so mixing in `admin` here would silently make the
// app's own document writes run as admin - and then they would no longer be writable by tei.
// Register entries are removed this way rather than with DELETE /api/register/{id}, which is
// still a stub (204, entry stays - see TODO.md).
const xquery = (code) =>
  cy.request({
    method: 'POST',
    url: restRoot,
    auth,
    headers: { 'Content-Type': 'application/xml' },
    body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${code}]]></text></query>`,
  });

const removeRegisterEntry = () =>
  xquery(`
    declare namespace tei = "http://www.tei-c.org/ns/1.0";
    let $persons := doc("${appRoot}/data/registers/persons.xml")
    return
      if ($persons//tei:person[@xml:id = "${GND_ID}"]) then
        (update delete $persons//tei:person[@xml:id = "${GND_ID}"], "deleted")
      else "absent"
  `).its('status').should('eq', 200);

/** Edit the stored entry's prose the way a register reader would - in the register only. */
const editRegisterProse = (text) =>
  xquery(`
    declare namespace tei = "http://www.tei-c.org/ns/1.0";
    let $entry := doc("${appRoot}/data/registers/persons.xml")//tei:person[@xml:id = "${GND_ID}"]
    return (update value $entry/tei:note with "${text}", "ok")
  `).its('status').should('eq', 200);

/** The record a GND connector hands over (gnd.js getRecord), as Custom.select() posts it. */
const gndRecord = (record) => {
  const payload = { ...record, id: GND_ID, name: record.preferredName };
  payload.gnd = record.id;
  payload.link = record.id;
  if (record.dateOfBirth) payload.birth = record.dateOfBirth[0];
  if (record.dateOfDeath) payload.death = record.dateOfDeath[0];
  if (record.biographicalOrHistoricalInformation) {
    payload.note = record.biographicalOrHistoricalInformation.join('; ');
  }
  return payload;
};

const createRegisterCopy = (payload) =>
  cy
    .request({
      method: 'POST',
      url: registerUrl,
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      failOnStatusCode: false,
    })
    .then(({ status, body }) => {
      expect(status, JSON.stringify(body).slice(0, 300)).to.eq(200);
      return body;
    });

/** Upload the fixture through the app's own document API. */
const resetDocument = (span) =>
  cy.request({ method: 'DELETE', url: documentUrl, failOnStatusCode: false }).then(() =>
    cy
      .request({
        method: 'PUT',
        url: documentUrl,
        headers: { 'Content-Type': 'application/xml' },
        body: fixture(span),
        failOnStatusCode: false,
      })
      .then(({ status, body }) => {
        expect(status, JSON.stringify(body)).to.be.oneOf([200, 201]);
      }),
  );

/** Canonical XML projection: same elements, same attributes (order-insensitive), same text. */
const canonical = (xml) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error(`not XML: ${String(xml).slice(0, 300)}`);
  }
  const walk = (node) => {
    if (node.nodeType === 3) return node.nodeValue; // text
    if (node.nodeType === 8) return ''; // comment
    const attrs = Array.from(node.attributes)
      .map((a) => `${a.name}="${a.value}"`)
      .sort()
      .join(' ');
    const children = Array.from(node.childNodes).map(walk).join('');
    return `<${node.nodeName}${attrs ? ` ${attrs}` : ''}>${children}</${node.nodeName}>`;
  };
  return walk(doc.documentElement);
};

const assertSameXml = (actual, expected, message) => {
  expect(canonical(actual), message).to.eq(canonical(expected));
};

/**
 * Canonical projection of the annotations the view rendered: the annotation attributes as
 * sorted JSON plus the annotated text. Rendered HTML is not compared - markup, whitespace and
 * class names belong to the view, not to the data model.
 */
const annotationProjection = () =>
  cy
    .get('pb-view-annotate')
    .shadow()
    .find('.annotation.authority')
    .then(($spans) =>
      Array.from($spans).map((span) => {
        const parse = (name) => {
          const raw = span.getAttribute(name);
          if (raw === null) return null;
          try {
            return JSON.parse(raw);
          } catch (e) {
            return raw;
          }
        };
        const sortKeys = (value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.keys(value)
                .sort()
                .reduce((acc, key) => ({ ...acc, [key]: sortKeys(value[key]) }), {})
            : value;
        return JSON.stringify(sortKeys(parse('data-annotation') || {}));
      }),
    );

describe('GUI roundtrip: annotated document <-> local register entry', () => {
  before(() => {
    cy.login();
  });

  beforeEach(() => {
    cy.login();
  });

  after(() => {
    cy.request({ method: 'DELETE', url: documentUrl, failOnStatusCode: false });
    removeRegisterEntry();
  });

  it('writes exactly the mapped attributes when a reconciled match is selected, and keeps them across a reload', () => {
    // A fresh, unannotated document: the editor has to create the span itself.
    resetDocument();
    removeRegisterEntry();

    cy.intercept('GET', 'https://lobid.org/gnd/search*', { fixture: 'gnd-search.json' });
    cy.intercept('GET', lobidRecord, { fixture: 'gnd-record.json' });

    cy.visit(annotateUrl, { auth });
    cy.get('pb-view-annotate').shadow().find('#view').should('contain.text', 'Piet Heyn');
    cy.wait(3000); // let pb-view-annotate finish its initial render before interacting

    // Select "Piet Heyn" the way a user does it: a native Selection range over the text node,
    // ended by a click (pb-view-annotate treats the click as "selection done").
    cy.get('pb-view-annotate')
      .shadow()
      .find('#view')
      .then(([contents]) => {
        const textNode = contents.ownerDocument.evaluate(
          'descendant::text()[contains(., "Piet Heyn")]',
          contents,
          null,
          XPathResult.FIRST_ORDERED_NODE_TYPE,
        ).singleNodeValue;
        expect(textNode, 'the text to annotate exists').to.exist;
        const win = textNode.ownerDocument.defaultView;
        win.getSelection().removeAllRanges();
        const range = textNode.ownerDocument.createRange();
        const start = textNode.textContent.indexOf('Piet Heyn');
        range.setStart(textNode, start);
        range.setEnd(textNode, start + 'Piet Heyn'.length);
        win.getSelection().addRange(range);
        return cy.wrap(textNode.parentElement);
      })
      .scrollIntoView()
      .click({ force: true });

    cy.get('.annotation-action[data-type="person"]').click();

    // Search the GND connector (intercepted) and link the returned match.
    cy.get('pb-authority-lookup').shadow().find('input#query').clear().type('Heyn');
    cy.contains('li', GND_NAME).find('button[title="link to"]').click({ force: true });

    // What the form shows is what ends up in the document: identity only.
    cy.get('input[name="ref"]').should('have.value', GND_ID);
    cy.get('input[name="key"]').should('have.value', GND_KEY);
    cy.get('input[name="link"]').should('have.value', GND_URI);
    // "person" additionally maps `gnd=extend:gnd` (see annotate-tei.html), resolved through
    // the intercepted authority record: the same identifier as an attribute of its own.
    cy.get('input[name="gnd"]', { timeout: 12000 }).should('have.value', GND_URI);
    // ... and the *nested* GND connector declares a mapping of its own (`role=extend:profession`,
    // lobid's property id), which the wrapper merges with its list: one field per authority,
    // because only that authority knows the property under that name. The fixture record's
    // professionOrOccupation is "Admiral".
    cy.get('input[name="role"]').should('have.value', 'Admiral');

    // The selected match is still a pending annotation at this point: the save dialog is what
    // writes it into the document (same flow as custom-annotate.cy.js).
    cy.intercept('PUT', '**/api/annotations/merge/**').as('save');
    cy.get('#document-save').should('be.visible').click();
    // The save dialog's first button is the cancel/close-panel one; the save button is the
    // only button in that dialog which is not it.
    cy.get('#commit button:not(.close-panel)').first().click();
    cy.wait('@save').its('response.statusCode').should('eq', 200);

    // Assert on the stored document rather than on the view, so this is about what the editor
    // wrote, not about how it re-renders.
    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .should((body) => {
        const doc = new DOMParser().parseFromString(body, 'application/xml');
        const spans = doc.getElementsByTagName('persName');
        expect(spans, 'exactly one persName was created').to.have.length(1);
        const span = spans[0];
        expect(span.textContent).to.eq('Piet Heyn');
        expect(span.getAttribute('ref')).to.eq(GND_ID);
        expect(span.getAttribute('key')).to.eq(GND_KEY);
        expect(span.getAttribute('link')).to.eq(GND_URI);
        expect(span.getAttribute('gnd')).to.eq(GND_URI);
        // The authority the match came from, resolved by the connector itself (GND's own
        // prefix) rather than a value of the candidate - `source=connector` in annotate-tei.html.
        expect(span.getAttribute('source')).to.eq('gnd');
        // The nested GND connector's own mapping, merged in by the wrapper.
        expect(span.getAttribute('role')).to.eq('Admiral');
        // Exactly the mapped attributes - nothing inferred, nothing else copied.
        expect(Array.from(span.attributes).map((a) => a.name).sort()).to.deep.eq([
          'gnd',
          'key',
          'link',
          'ref',
          'role',
          'source',
        ]);
      });

    // Selecting a match also created the local copy (Custom.select posts the connector
    // record). That is a register entry - the document is finished at this point.
    cy.request({ method: 'GET', url: registerUrl }).its('status').should('eq', 200);

    // Reload: the annotated document must come back with the same annotation.
    cy.intercept('GET', lobidRecord, { fixture: 'gnd-record.json' });
    cy.visit(annotateUrl, { auth });
    cy.wait(3000);
    annotationProjection().should('deep.eq', [
      JSON.stringify({
        gnd: GND_URI,
        key: GND_KEY,
        link: GND_URI,
        ref: GND_ID,
        role: 'Admiral',
        source: 'gnd',
      }),
    ]);
  });

  it('shows the authority record while no local entry exists, the local prose once there is one, and never copies that prose into the document', () => {
    resetDocument(
      `<persName ref="${GND_ID}" key="${GND_KEY}" link="${GND_URI}">Piet Heyn</persName>`,
    );
    removeRegisterEntry();

    let source;

    // Phase 1: no local entry -> the register answers 404 and the authority is asked.
    cy.intercept('GET', `**/api/register/person/${GND_ID}`).as('register');
    cy.intercept('GET', lobidRecord, { fixture: 'gnd-record.json' }).as('lobid');

    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .then((body) => {
        source = body;
      });

    cy.visit(annotateUrl, { auth });
    cy.wait(3000);
    cy.get('.annotation.authority').contains('Piet Heyn').scrollIntoView().click({ force: true });

    cy.wait('@register').its('response.statusCode').should('eq', 404);
    cy.wait('@lobid').its('response.statusCode').should('eq', 200);

    cy.get('.info').should(($info) => {
      const text = $info.text();
      expect(text, 'the authority preview is shown').to.include('1577-11-25');
      expect(text, 'the authority preview is shown').to.include('1629-06-20');
      expect(text, 'not the local-register fallback').not.to.include('not found');
    });

    // Phase 2: create the local copy (the same payload the connector posts) and give it prose
    // a register reader typed in.
    cy.fixture('gnd-record.json').then((record) => createRegisterCopy(gndRecord(record)));
    editRegisterProse('LOCAL PROSE ONLY');

    cy.intercept('GET', `**/api/register/person/${GND_ID}`).as('register2');
    cy.intercept('GET', lobidRecord, { fixture: 'gnd-record.json' }).as('lobid2');

    cy.visit(annotateUrl, { auth });
    cy.wait(3000);
    cy.get('.annotation.authority').contains('Piet Heyn').scrollIntoView().click({ force: true });

    cy.wait('@register2').its('response.statusCode').should('eq', 200);
    cy.get('.info').should(($info) => {
      const text = $info.text();
      expect(text, 'the local entry prose is shown').to.include('LOCAL PROSE ONLY');
      expect(text, 'the authority record is no longer consulted').not.to.include('1577-11-25');
    });
    // No authority request at all once the entry exists.
    cy.get('@lobid2.all').should('have.length', 0);

    // Prose belongs to the register: the document is unchanged, and it never contains it.
    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .should((body) => {
        assertSameXml(body, source, 'document with the entry present');
        expect(body, 'prose stays in the register').not.to.include('LOCAL PROSE ONLY');
      });

    // ...and back to absent: the document still does not care.
    removeRegisterEntry();
    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .should((body) => {
        assertSameXml(body, source, 'document with the entry absent again');
      });
  });

  it('degrades to "not found" for an id no authority and no local entry knows, without changing the document', () => {
    // A local-only id (the demo data's own kbga-* namespace) with no register entry behind it:
    // the register answers 404, this app's own reconciliation service answers the preview with
    // "Entity not found.", and the GND connector is never asked (it does not accept the id).
    const localOnly = 'kbga-actors-999';
    resetDocument(`<persName ref="${localOnly}" key="Unbekannt">Piet Heyn</persName>`);
    removeRegisterEntry();

    let source;
    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .then((body) => {
        source = body;
      });

    cy.intercept('GET', `**/api/register/person/${localOnly}`).as('register');
    cy.intercept('GET', '**/api/reconcile/preview*').as('preview');
    cy.intercept('GET', /^https:\/\/lobid\.org\/gnd\/(?!search)/).as('lobid');

    cy.visit(annotateUrl, { auth });
    cy.wait(3000);
    cy.get('.annotation.authority').contains('Piet Heyn').scrollIntoView().click({ force: true });

    cy.wait('@register').its('response.statusCode').should('eq', 404);

    cy.get('.info').should(($info) => {
      expect($info.text().toLowerCase(), 'detail popup degrades').to.include('not found');
    });
    // No authority is consulted for an id it does not own.
    cy.get('@lobid.all').should('have.length', 0);

    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .should((body) => {
        assertSameXml(body, source, 'document is unaffected by the failed lookup');
      });
    // The annotation itself is still rendered and still carries its id.
    annotationProjection().should('deep.eq', [
      JSON.stringify({ key: 'Unbekannt', ref: localOnly }),
    ]);
  });

  it("keeps each annotation's own authority, even after another match was selected in the same session", () => {
    // A `fields` mapping writes its targets into hidden inputs created on selection (see
    // annotate.js' applyFieldValues), and those inputs outlive the annotation they were created
    // for. Editing a *different* annotation afterwards must therefore not write the earlier
    // match's values into it: showForm() resets the form and pre-fills it from the annotation's
    // own attributes, so an annotation recording @source="register_person" keeps it even though
    // the hidden input still exists from the previous selection.
    resetDocument(
      `<persName ref="${GND_ID}" key="${GND_KEY}" link="${GND_URI}" source="gnd">Piet Heyn</persName>` +
        ` and <persName ref="kbga-actors-27" key="Barth-Peter" source="register_person">Peter Barth</persName>`,
    );
    removeRegisterEntry();
    cy.intercept('GET', lobidRecord, { fixture: 'gnd-record.json' });

    cy.visit(annotateUrl, { auth });
    cy.get('pb-view-annotate').shadow().find('#view').should('contain.text', 'Piet Heyn');
    cy.wait(3000);

    // Edit the first entity, then link it to a *different* authority than the one it came from -
    // this is what creates the hidden `source` input for the rest of the page session.
    cy.get('.annotation.authority').contains('Piet Heyn').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(1000);
    cy.window().then((win) => {
      win.pbEvents.emit('pb-authority-select', 'transcription', {
        properties: { ref: GND_ID, key: GND_KEY, source: 'local' },
      });
    });
    cy.get('input[name="source"]').should('have.value', 'local');
    cy.wait(2000); // the selection is saved (autoSave) before moving on

    // Now edit the second entity in the same session: its own @source, not the leftover "local".
    cy.get('.annotation.authority').contains('Peter Barth').scrollIntoView().click({ force: true });
    cy.wait(500);
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });
    cy.wait(1000);
    cy.get('input[name="source"]').should('have.value', 'register_person');

    cy.intercept('PUT', '**/api/annotations/merge/**').as('save');
    cy.get('#document-save').should('be.visible').click();
    cy.get('#commit button:not(.close-panel)').first().click();
    cy.wait('@save').its('response.statusCode').should('eq', 200);

    cy.request({ method: 'GET', url: documentUrl })
      .its('body')
      .should((body) => {
        const spans = new DOMParser()
          .parseFromString(body, 'application/xml')
          .getElementsByTagName('persName');
        expect(spans, 'both annotations are still there').to.have.length(2);
        // The re-selected entity records the authority it was just linked to ...
        expect(spans[0].getAttribute('source')).to.eq('local');
        // ... while the other one keeps its own, untouched.
        expect(spans[1].getAttribute('source')).to.eq('register_person');
        expect(spans[1].getAttribute('ref')).to.eq('kbga-actors-27');
      });
  });
});
