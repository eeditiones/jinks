// Two entity-identifier conventions coexist, and editing a document must never migrate it from
// one to the other:
//
//   A. upstream TEI Publisher: the id goes into @key and nothing else is written
//      (`<persName key="legacy-id">`);
//   B. id + label: the id goes into @ref, @key carries the canonicalized label, plus @link
//      (`<persName key="Ref-Label" ref="legacy-id">`).
//
// Which one this app *writes* is one setting, config.json's
// features.annotate.configs.tei.key: "key" is the upstream default, "ref" is convention B.
// Reading is lenient - the other attribute is tried as a fallback, so a document written
// under the other convention still resolves and stays editable (see
// test/cypress/e2e/api/entity-attributes.cy.js for the storage-level half of that contract).
//
// What this spec pins is the *editor* half, which cannot be tested through the merge endpoint:
// an annotation whose id sits in the attribute this app does not write has to be shown in the
// form's one visible id field anyway (otherwise the user sees an empty "Reference" for an
// entity that clearly has one), and saving has to put the id back where it came from.
//
// Deliberately configuration-agnostic: the app's configured key attribute is read from
// context.json and every expectation is derived from it, so the same spec runs unchanged
// against an app configured either way (docker/app-config.json and
// docker/app-config-keylegacy.json).

const docPath = 'sermons/key-convention.xml';
const annotateUrl = `/${docPath}?template=annotate-tei.html&odd=annotations&view=single`;
const documentUrl = `/api/document/${encodeURIComponent(docPath)}`;
const auth = { username: 'tei', password: 'simple' };

// baseUrl is an absolute URL; the XQuery side needs the database path of the same app.
const appRoot = new URL(Cypress.config('baseUrl')).pathname.replace('/exist/apps/', '/db/apps/');
const restRoot = new URL(Cypress.config('baseUrl')).origin + '/exist/rest/db';

// A real register entry, so the rendered span is an authority annotation (the ODD decides that
// by resolving the id) and the editor behaves exactly as it does for a live document.
const LEGACY_ID = 'kbga-actors-27';
const TEXT = 'Zeta';

// Direct XQuery, run as the same `tei` user the rest of the spec logs in as (cy.request()
// caches basic-auth credentials per origin, so mixing in `admin` would silently change who the
// app's own writes run as).
const xquery = (code) =>
  cy.request({
    method: 'POST',
    url: restRoot,
    auth,
    headers: { 'Content-Type': 'application/xml' },
    body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${code}]]></text></query>`,
  });

const removeDocument = () =>
  cy.request({ method: 'DELETE', url: documentUrl, failOnStatusCode: false });

/** A one-paragraph document with an already-annotated entity of the *old* convention. */
const fixture = `<TEI xmlns="http://www.tei-c.org/ns/1.0">
  <teiHeader>
    <fileDesc>
      <titleStmt><title>key convention probe</title></titleStmt>
      <publicationStmt><p>test fixture, deleted again in after()</p></publicationStmt>
      <sourceDesc><p>test fixture</p></sourceDesc>
    </fileDesc>
  </teiHeader>
  <text>
    <body>
      <p><persName key="${LEGACY_ID}">${TEXT}</persName> was a Swiss pastor.</p>
    </body>
  </text>
</TEI>`;

const resetDocument = () =>
  removeDocument().then(() =>
    cy
      .request({
        method: 'PUT',
        url: documentUrl,
        headers: { 'Content-Type': 'application/xml' },
        body: fixture,
        failOnStatusCode: false,
      })
      .then(({ status, body }) => {
        expect(status, JSON.stringify(body)).to.be.oneOf([200, 201]);
      }),
  );

/** The persName as stored, as a plain map of attribute name -> value. */
const storedAttributes = () =>
  cy.request({ method: 'GET', url: documentUrl }).its('body').then((body) => {
    const doc = new DOMParser().parseFromString(String(body), 'application/xml');
    const spans = doc.getElementsByTagName('persName');
    expect(spans, 'exactly one persName in the document').to.have.length(1);
    return Array.from(spans[0].attributes).reduce((acc, a) => {
      acc[a.name] = a.value;
      return acc;
    }, {});
  });

describe('GUI: editing an annotation keeps the identifier convention it already has', () => {
  let configuredKey;
  let otherKey;

  before(() => {
    cy.login();
    // context.json is where Jinks merges the profile defaults with this app's own config.json,
    // so this is the value the page, the generated config module and the connectors all see.
    xquery(`util:binary-to-string(util:binary-doc("${appRoot}/context.json"))`)
      .its('body')
      .then((body) => {
        const context = JSON.parse(body);
        configuredKey = context.features.annotate.configs.tei.key;
        otherKey = configuredKey === 'key' ? 'ref' : 'key';
        expect(
          ['key', 'ref'],
          'context.json configures one of the two known id attributes',
        ).to.include(configuredKey);
      });
    resetDocument();
  });

  beforeEach(() => {
    cy.login();
  });

  after(() => {
    removeDocument();
  });

  it('shows the id of an annotation that stores it elsewhere, and puts it back on save', () => {
    cy.visit(annotateUrl, { auth });
    // Generous timeout: pb-view-annotate fetches the document asynchronously, and on a container
    // whose ODDs were just recompiled that can take well over the 4s a retryable assertion waits
    // by default (which shows up as "rendered nothing" rather than as a slow request).
    cy.get('pb-view-annotate', { timeout: 20000 })
      .shadow()
      .find('#view')
      .should('contain.text', TEXT);
    cy.wait(3000); // let pb-view-annotate finish its initial render before interacting

    // Open the existing annotation's form the way a user does it: click the span, then its
    // pencil button.
    // The annotation spans live in pb-view-annotate's shadow root.
    cy.get('pb-view-annotate')
      .shadow()
      .find('.annotation.authority')
      .contains(TEXT)
      .scrollIntoView()
      .click({ force: true });
    cy.wait(500); // Tippy.js popup mount
    cy.get('paper-icon-button[icon="icons:create"]').click({ force: true });

    // The form has exactly one visible id field, named after the attribute *this app* writes.
    // The stored id has to appear there regardless of which convention the document uses.
    cy.get(`input[name="${configuredKey}"]`).should('have.value', LEGACY_ID);

    // ...and only there: the other attribute must not be submitted with a copy of the id, or the
    // annotation would gain a second identifier. Depending on the configuration that field
    // either does not exist at all (the form template only declares the id field, and the
    // label/link/gnd inputs are created on demand when a match is selected - see
    // annotations.js' applyFieldValues) or exists empty.
    cy.get('#edit-form').then(($form) => {
      const field = $form[0].querySelector(`input[name="${otherKey}"]`);
      expect(field ? field.value : '', `@${otherKey} is not filled in by the editor`).to.eq('');
    });

    cy.intercept('PUT', '**/api/annotations/merge/**').as('save');
    cy.get('#document-save').should('be.visible').click();
    cy.get('#commit button:not(.close-panel)').first().click();
    cy.wait('@save').its('response.statusCode').should('eq', 200);

    // The document is byte-for-byte what it was: no attribute gained, none lost, and above all
    // no migration to the other convention. Editing an old annotation is not a rewrite.
    storedAttributes().then((attributes) => {
      expect(attributes, 'the id is still where it was').to.deep.eq({ key: LEGACY_ID });
    });
  });
});
