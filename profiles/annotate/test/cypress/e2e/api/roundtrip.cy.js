// Roundtrip contract of an annotated document and its local register entry.
//
// The annotate editor keeps two stores apart, and the whole point of that split is that
// neither of them depends on the other being in a particular state:
//
//   * the DOCUMENT stores the entity's identity only - the attributes written by the shipped
//     `fields="ref=id,key=label,link=link"` mapping: @ref (the id the annotation points at),
//     @key (the label, slugified) and @link (the authority's own URL). Values come from the
//     matched candidate at selection time and are never re-read from the register;
//   * the LOCAL REGISTER ENTRY stores prose for the register browsers plus the local id
//     namespace that lets @ref resolve inside the app.
//
// Consequences pinned here (see also annotations.xml, "What is copied into a local register
// entry"):
//
//   1. Saving the same annotation twice must not change the document - reloading an annotated
//      document and saving it again has to be a no-op, not a slow accumulation of drift.
//   2. Creating or deleting the register entry must not change the document or its rendering.
//      A document renders, and its spans stay resolvable, with no local entry at all.
//   3. Re-creating a register entry from the same record must reproduce the same entry: for an
//      existing id the server answers `{status: "found"}` and leaves the entry untouched.
//
// Identity is asserted at the XML data model level (element/attribute names and values,
// attribute order insignificant) rather than byte-for-byte: the saved bytes happen to be
// stable today, but attribute order comes from an XQuery map and is not a promised property.
//
// Register entries are removed with direct XQuery rather than DELETE /api/register/{id}:
// that route is still a stub (204, entry stays - see TODO.md). The document is created and
// deleted through /api/document, so no hand-made DB state is required.
//
// Every test builds its own state from scratch: Cypress retries a failed test (retries: 2 in
// cypress.config), and a wrap is *not* idempotent - wrapping the same range twice nests a
// second <persName> inside the first one. Retry-safety therefore means "reset the document,
// then act", not "assume the previous attempt cleaned up".

const docPath = 'sermons/roundtrip-probe.xml';
const mergeUrl = `/api/annotations/merge/${encodeURIComponent(docPath)}`;
const documentUrl = `/api/document/${encodeURIComponent(docPath)}`;
const renderedUrl = `${documentUrl}/html?odd=annotations.odd`;

// The same GND record the GUI spec uses (fixtures gnd-record.json / gnd-search.json).
const GND_ID = 'gnd-118774352';
const GND_URI = 'https://d-nb.info/gnd/118774352';
const GND_NAME = 'Heyn, Piet';
const GND_KEY = 'Heyn-Piet';
const registerUrl = `/api/register/person/${GND_ID}`;

// baseUrl is an absolute URL; the XQuery side needs the database path of the same app.
const appRoot = new URL(Cypress.config('baseUrl')).pathname.replace(
  '/exist/apps/',
  '/db/apps/',
);
const docDbPath = `${appRoot}/data/${docPath}`;
const restRoot = new URL(Cypress.config('baseUrl')).origin + '/exist/rest/db';

const fixture = `<TEI xmlns="http://www.tei-c.org/ns/1.0">
  <teiHeader>
    <fileDesc>
      <titleStmt><title>roundtrip probe</title></titleStmt>
      <publicationStmt><p>test fixture, deleted again in after()</p></publicationStmt>
      <sourceDesc><p>test fixture</p></sourceDesc>
    </fileDesc>
  </teiHeader>
  <text>
    <body>
      <p>Piet Heyn was a Dutch admiral.</p>
      <p>He captured the Spanish silver fleet in 1628.</p>
    </body>
  </text>
</TEI>`;

// Direct XQuery: used for the two things the app's API cannot do - read a node id (needed to
// address an annotation) and remove a register entry (see TODO.md: DELETE /api/register/{id}
// is a stub). It runs as the same `tei` user the rest of the spec logs in as: cy.request()
// caches basic-auth credentials per origin, so mixing in `admin` here would silently make the
// app's own document writes run as admin - and then they would no longer be writable by tei.
const xquery = (code) =>
  cy.request({
    method: 'POST',
    url: restRoot,
    auth: { username: 'tei', password: 'simple' },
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

const nodeIdOf = (xpath) =>
  xquery(`
    declare namespace tei = "http://www.tei-c.org/ns/1.0";
    string(util:node-id(doc("${docDbPath}")${xpath}))
  `).then(({ body }) => {
    // REST XQuery answers with the raw string when wrap=no and the result is atomic.
    const id = String(body).trim();
    expect(id, `node id for ${xpath}`).to.match(/^[0-9.]+$/);
    return id;
  });

// Canonical XML projection: same elements, same attributes (order-insensitive), same text.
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

/** Number of <persName> elements in a serialized TEI document. */
const persNameCount = (xml) =>
  new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagName('persName')
    .length;

const properties = {
  ref: GND_ID,
  key: GND_KEY,
  link: GND_URI,
};

/** Upload the pristine fixture again and return the node id of the first paragraph. */
const resetDocument = () => {
  cy.request({ method: 'DELETE', url: documentUrl, failOnStatusCode: false });
  cy.request({
    method: 'PUT',
    url: documentUrl,
    headers: { 'Content-Type': 'application/xml' },
    body: fixture,
    failOnStatusCode: false,
  }).then(({ status, body }) => {
    expect(status, JSON.stringify(body)).to.be.oneOf([200, 201]);
  });
  return nodeIdOf('//tei:text/tei:body/tei:p[1]');
};

/** Wrap "Piet Heyn" in the first paragraph; resolves to the merge response body. */
const wrapPerson = (paragraph) =>
  cy
    .request({
      method: 'PUT',
      url: mergeUrl,
      headers: { 'Content-Type': 'application/json' },
      body: {
        annotations: [
          {
            type: 'person',
            context: paragraph,
            start: 0,
            end: 9, // "Piet Heyn"
            text: 'Piet Heyn',
            properties,
          },
        ],
      },
      failOnStatusCode: false,
    })
    .then(({ status, body }) => {
      expect(status, JSON.stringify(body).slice(0, 300)).to.eq(200);
      return body;
    });

/** Create the local register copy of the GND record; resolves to the response body. */
const createRegisterCopy = (payload = { id: GND_ID, name: GND_NAME, gnd: '118774352', source: 'GND' }) =>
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

/** GET the register entry as the app's own JSON view, asserting the expected status. */
const registerEntry = (expectedStatus) =>
  cy
    .request({ method: 'GET', url: registerUrl, failOnStatusCode: false })
    .then(({ status, body }) => {
      expect(status, JSON.stringify(body).slice(0, 300)).to.eq(expectedStatus);
      return body;
    });

describe('roundtrip: annotated document <-> local register entry', () => {
  before(() => {
    cy.login();
  });

  // Cypress clears cookies between tests (testIsolation), so every test logs in again - same
  // pattern as annotations.cy.js.
  beforeEach(() => {
    cy.login();
  });

  after(() => {
    cy.request({ method: 'DELETE', url: documentUrl, failOnStatusCode: false });
    removeRegisterEntry();
  });

  it('wraps an unannotated name and stores ref/key/link verbatim', () => {
    resetDocument().then((paragraph) => {
      wrapPerson(paragraph).then((body) => {
        expect(body.changes).to.have.length(1);

        const doc = new DOMParser().parseFromString(body.content, 'application/xml');
        const spans = doc.getElementsByTagName('persName');
        expect(spans, 'exactly one persName was created').to.have.length(1);
        const span = spans[0];
        expect(span.textContent).to.eq('Piet Heyn');
        // Exactly the three mapped attributes - nothing inferred, nothing dropped.
        expect(span.getAttribute('ref')).to.eq(GND_ID);
        expect(span.getAttribute('key')).to.eq(GND_KEY);
        expect(span.getAttribute('link')).to.eq(GND_URI);
        expect(Array.from(span.attributes).map((a) => a.name).sort()).to.deep.eq([
          'key',
          'link',
          'ref',
        ]);
      });
    });
  });

  it('saving the same annotation again does not change the document', () => {
    resetDocument().then((paragraph) => {
      wrapPerson(paragraph)
        .then(() =>
          nodeIdOf('//tei:text/tei:body/tei:p[1]/tei:persName'),
        )
        .then((spanId) => {
          // `context` and `node` are both required for a modify and are the same node id.
          const save = () =>
            cy
              .request({
                method: 'PUT',
                url: mergeUrl,
                headers: { 'Content-Type': 'application/json' },
                body: {
                  annotations: [
                    { type: 'modify', context: spanId, node: spanId, properties },
                  ],
                },
                failOnStatusCode: false,
              })
              .then(({ status, body }) => {
                expect(status, JSON.stringify(body).slice(0, 300)).to.eq(200);
                return body;
              });

          // Repeat deliberately: an editor reloads and re-saves constantly, and once the
          // annotation matches what is stored each save must leave the document untouched.
          // Note that `changes` is the list of elements the merge *touched*, not a diff: it
          // names the modified span even when nothing about it changed (measured). The
          // document itself is what has to be stable.
          save()
            .then((body) => {
              expect(body.changes, 'the touched span is reported').to.have.length(1);
              expect(persNameCount(body.content)).to.eq(1);
              return body.content;
            })
            .then((first) => {
              save().then((body) => {
                assertSameXml(body.content, first, 'second identical save');
                expect(persNameCount(body.content)).to.eq(1);
                save().then((third) => {
                  assertSameXml(third.content, first, 'third identical save');
                  // What the save returned is what is on disk - reloading gives the same
                  // document.
                  cy.request({ method: 'GET', url: documentUrl }).then(({ body: stored }) => {
                    assertSameXml(stored, first, 'stored document equals the saved content');
                  });
                });
              });
            });
        });
    });
  });

  it('creating or deleting the register entry does not change the document', () => {
    resetDocument().then((paragraph) => {
      wrapPerson(paragraph).then(() => {
        // Start from "absent" no matter what a previous attempt left behind.
        removeRegisterEntry();
        registerEntry(404);

        let source;
        let rendered;
        cy.request({ method: 'GET', url: documentUrl })
          .its('body')
          .then((body) => {
            source = body;
          });
        cy.request({ method: 'GET', url: renderedUrl })
          .its('body')
          .then((body) => {
            rendered = body;
            expect(String(body), 'the span is rendered').to.include('annotation-person');
          });

        // Entry present...
        createRegisterCopy();
        registerEntry(200);

        cy.request({ method: 'GET', url: documentUrl })
          .its('body')
          .should((body) => {
            assertSameXml(body, source, 'document with the entry present');
          });
        cy.request({ method: 'GET', url: renderedUrl })
          .its('body')
          .should((body) => {
            expect(body, 'rendering does not consult the register').to.eq(rendered);
          });

        // ...and gone again. The document is not an input to the register, nor the other way
        // round.
        removeRegisterEntry();
        registerEntry(404);

        cy.request({ method: 'GET', url: documentUrl })
          .its('body')
          .should((body) => {
            assertSameXml(body, source, 'document with the entry absent');
          });
        cy.request({ method: 'GET', url: renderedUrl })
          .its('body')
          .should((body) => {
            expect(body, 'rendering is unchanged without the entry').to.eq(rendered);
          });
      });
    });
  });

  it('re-creating the same register entry reproduces it exactly', () => {
    removeRegisterEntry();
    registerEntry(404);

    let firstEntry;
    createRegisterCopy().then((body) => {
      expect(body.status).to.be.oneOf(['created', 'updated']);
    });

    // The stored entry is a faithful snapshot: id, provenance, prose, and the GND identifier
    // as TEI - not the connector's JSON.
    registerEntry(200).then((body) => {
      expect(body.id).to.eq(GND_ID);
      expect(body.strings).to.include(GND_NAME);
      expect(body.details).to.include(GND_NAME);
      firstEntry = body.details;
    });
    xquery(`
      declare namespace tei = "http://www.tei-c.org/ns/1.0";
      let $e := doc("${appRoot}/data/registers/persons.xml")//tei:person[@xml:id = "${GND_ID}"]
      return string-join((
        "source=" || string($e/@source),
        "synced=" || string($e/@synced),
        "idno=" || string($e/tei:idno[@type = "GND"]),
        "name=" || string($e/tei:persName[@type = "main"])
      ), "|")
    `).then(({ body }) => {
      const [source, synced, idno, name] = String(body).trim().split('|');
      expect(source).to.eq('source=GND');
      expect(synced, '@synced records when the copy was taken').to.match(
        /^synced=\d{4}-\d{2}-\d{2}$/,
      );
      expect(idno).to.eq(`idno=${GND_URI}`);
      expect(name).to.eq(`name=${GND_NAME}`);
    });

    // Selecting the same match twice must not rewrite the entry (server: {status: "found"}).
    createRegisterCopy({
      id: GND_ID,
      name: 'IGNORED - the entry already exists',
      source: 'GND',
    }).then((body) => {
      expect(body.status).to.eq('found');
    });
    registerEntry(200).then((body) => {
      expect(body.details).to.eq(firstEntry);
    });

    // Delete and rebuild from the same record: identical again. (@synced is a date, so this
    // holds for a re-create on the same day; the assertion deliberately excludes it.)
    removeRegisterEntry();
    registerEntry(404);
    createRegisterCopy();
    registerEntry(200).then((body) => {
      assertSameXml(
        `<entry>${body.details}</entry>`,
        `<entry>${firstEntry}</entry>`,
        'entry rebuilt from the same record',
      );
    });
  });
});
