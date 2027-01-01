// Entity identifier attributes: @key vs @ref.
//
// Two conventions coexist in the wild and both must keep working *as they are*:
//
//   A. legacy TEI Publisher: the entity id goes into @key (`<persName key="kbga-actors-27">`),
//      nothing else is written. This is what the upstream annotate profile does today
//      (config.json's features.annotate.configs.tei.key = "key").
//   B. id + label: the id goes into @ref, @key carries the canonicalized label, plus @link
//      (and @gnd for persons) - what a `fields="ref=id,key=label,link=link"` mapping writes
//      (`<persName key="Peter-Barth" ref="kbga-actors-27">`).
//
// A collection may hold documents of either shape, and the demo data already does: see
// sermons/27003.xml (convention B), demo/kant_rvernunft_1781.TEI-P5.xml and
// docx/test.docx.xml (a URI in @ref and no @key at all).
//
// The rules pinned here:
//
//   1. The app never *migrates* an annotation: whichever attribute already holds an
//      annotation's id keeps holding it after an edit. A legacy span in an app configured for
//      convention B stays a legacy span; nothing is rewritten to @ref.
//   2. Attributes the editor does not map are preserved. Editing an entity must not drop
//      @type/@corresp/@n/... (the merge used to rebuild the element from the submitted
//      properties map alone, silently discarding everything else).
//   3. A property submitted with an empty value removes exactly that attribute and nothing
//      else - that is how the editor clears a field the user emptied.
//   4. Reading (occurrence counts, register lookup) considers both attributes, so a document
//      of the "other" convention still resolves inside this app.
//   5. The authority a match came from is written as @source when a connector's `fields` mapping
//      asks for it (`source=connector`, see the profile's annotate-tei.html) - as an ordinary
//      property, so it is preserved by later edits that do not mention it.
//
// The payloads used below are the shapes annotations.js actually submits: the id under the
// name of the annotation's own id attribute, plus the mapped label/link/gnd fields.

const docPath = 'sermons/entity-attributes-probe.xml';
const mergeUrl = `/api/annotations/merge/${encodeURIComponent(docPath)}`;
const documentUrl = `/api/document/${encodeURIComponent(docPath)}`;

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
      <titleStmt><title>entity attribute probe</title></titleStmt>
      <publicationStmt><p>test fixture, deleted again in after()</p></publicationStmt>
      <sourceDesc><p>test fixture</p></sourceDesc>
    </fileDesc>
  </teiHeader>
  <text>
    <body>
      <p xml:id="legacy"><persName key="legacy-id">Alpha</persName></p>
      <p xml:id="refstyle"><persName key="Ref-Label" ref="ref-style-id">Beta</persName></p>
      <p xml:id="extras"><persName key="attr-owner" type="person" corresp="#other">Gamma</persName></p>
      <p xml:id="provenance"><persName key="prov-id">Epsilon</persName></p>
      <p xml:id="provenance-reedit"><persName ref="gnd-118540238" key="Goethe" source="gnd">Zeta</persName></p>
      <p xml:id="uriref"><persName ref="http://d-nb.info/gnd/118559796">Kant</persName></p>
    </body>
  </text>
</TEI>`;

// Direct XQuery: creating the fixture and reading node ids are the two things the app's API
// cannot do. Runs as the same `tei` user the rest of the spec logs in as (cy.request() caches
// basic-auth credentials per origin, so mixing in `admin` would silently change who the app's
// own writes run as).
const xquery = (code) =>
  cy.request({
    method: 'POST',
    url: restRoot,
    auth: { username: 'tei', password: 'simple' },
    headers: { 'Content-Type': 'application/xml' },
    body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${code}]]></text></query>`,
  });

const removeDocument = () =>
  cy
    .request({
      method: 'DELETE',
      url: `/api/document/${encodeURIComponent(docPath)}`,
      failOnStatusCode: false,
    })
    .then(() => undefined);

const createDocument = () =>
  // base64 keeps quoting/newlines out of the XQuery string literal (an XQuery literal escapes a
  // quote by doubling it, not by a backslash, so embedding the XML directly is a trap).
  xquery(`
    let $doc := parse-xml(util:base64-decode("${btoa(fixture)}"))
    let $store := xmldb:store("${appRoot}/data/sermons", "entity-attributes-probe.xml", $doc)
    return "created"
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

// Apply a list of annotations without storing anything (POST, not PUT), returning the merged
// XML as a DOM document.
const merge = (annotations) =>
  cy
    .request({
      method: 'POST',
      url: mergeUrl,
      headers: { 'Content-Type': 'application/json' },
      body: { annotations },
      failOnStatusCode: false,
    })
    .then(({ status, body }) => {
      expect(status, JSON.stringify(body).slice(0, 400)).to.eq(200);
      const doc = new DOMParser().parseFromString(body.content, 'application/xml');
      expect(
        doc.getElementsByTagName('parsererror').length,
        `merged content parses: ${body.content}`,
      ).to.eq(0);
      return doc;
    });

const modify = (nodeId, properties) =>
  merge([{ type: 'modify', context: nodeId, node: nodeId, properties }]);

// The attributes of the single persName inside the paragraph with @xml:id = $paraId, as a
// plain object (attribute order is not part of the contract).
const person = (doc, paraId) => {
  const para = doc.evaluate(
    `//*[local-name()='p'][@*[local-name()='id']='${paraId}']/*[local-name()='persName']`,
    doc,
    null,
    XPathResult.FIRST_ORDERED_NODE_TYPE,
    null,
  ).singleNodeValue;
  expect(para, `persName in #${paraId}`).to.not.be.null;
  const attrs = {};
  for (const attr of Array.from(para.attributes)) {
    attrs[attr.name] = attr.value;
  }
  return { name: para.localName, attrs, text: para.textContent };
};

// Read a text resource out of the deployed app (config.json, a generated .xqm module, a page
// template). A plain REST GET would *execute* an .xql/.xqm resource instead of returning its
// source, so this goes through util:binary-doc, and asks for base64 because the source may
// contain markup the REST serialiser would escape.
const readText = (dbPath) =>
  xquery(`
    let $text :=
      if (util:binary-doc-available("${dbPath}")) then
        util:binary-to-string(util:binary-doc("${dbPath}"))
      else
        serialize(doc("${dbPath}"))
    return $text => util:base64-encode()
  `).then(({ body }) => Buffer.from(String(body).trim(), 'base64').toString('utf8'));

describe('entity id attributes: @key vs @ref', () => {
  before(() => {
    cy.login();
    removeDocument().then(() => createDocument());
  });

  after(() => {
    removeDocument();
  });

  beforeEach(() => {
    cy.login();
  });

  it('keeps attributes the editor does not map when the id attribute is re-assigned', () => {
    nodeIdOf("//tei:text/tei:body/tei:p[@*[local-name()='id']='extras']/tei:persName")
      .then((nodeId) => modify(nodeId, { key: 'new-id' }))
      .then((doc) => {
        const persName = person(doc, 'extras');
        expect(persName.attrs, 'the re-assigned id').to.have.property('key', 'new-id');
        expect(persName.attrs, '@type survives the edit').to.have.property('type', 'person');
        expect(persName.attrs, '@corresp survives the edit').to.have.property('corresp', '#other');
      });
  });

  it('removes exactly the attribute whose submitted value is empty', () => {
    nodeIdOf("//tei:text/tei:body/tei:p[@*[local-name()='id']='extras']/tei:persName")
      .then((nodeId) => modify(nodeId, { key: 'attr-owner', corresp: '' }))
      .then((doc) => {
        const persName = person(doc, 'extras');
        expect(persName.attrs, 'the cleared attribute is gone').to.not.have.property('corresp');
        expect(persName.attrs, 'the id is unchanged').to.have.property('key', 'attr-owner');
        expect(persName.attrs, '@type still survives').to.have.property('type', 'person');
      });
  });

  it('writes the authority a match came from as @source, and keeps it on a later edit', () => {
    // A `fields="...,source=connector"` mapping (see the profile's annotate-tei.html) submits the
    // authority's name as an ordinary property called "source", so it is written like any other
    // mapped property. The token itself is resolved by the connector (Registry.connectorId); the
    // editor only ever submits a property map.
    nodeIdOf("//tei:text/tei:body/tei:p[@*[local-name()='id']='provenance']/tei:persName")
      .then((nodeId) => modify(nodeId, { ref: 'gnd-118540238', key: 'Goethe', source: 'gnd' }))
      .then((doc) => {
        expect(
          person(doc, 'provenance').attrs,
          'the provenance is written next to the id',
        ).to.include({
          ref: 'gnd-118540238',
          source: 'gnd',
        });
        // Re-opening an existing annotation and changing something else: the editor only submits
        // the fields it has a form field for, and an unmapped attribute must survive (rule 2) -
        // otherwise @source would be silently dropped the first time a user edits the entity.
        return nodeIdOf(
          "//tei:text/tei:body/tei:p[@*[local-name()='id']='provenance-reedit']/tei:persName",
        ).then((id) => modify(id, { ref: 'gnd-118540239' }));
      })
      .then((doc) => {
        const persName = person(doc, 'provenance-reedit');
        expect(persName.attrs, '@source survives a later edit').to.have.property('source', 'gnd');
        expect(persName.attrs, 'the id is the new one').to.have.property('ref', 'gnd-118540239');
        expect(persName.attrs, 'the label survives too').to.have.property('key', 'Goethe');
      });
  });

  it('never introduces an id attribute the editor did not submit', () => {
    nodeIdOf("//tei:text/tei:body/tei:p[@*[local-name()='id']='legacy']/tei:persName")
      .then((nodeId) => modify(nodeId, { key: 'legacy-id2' }))
      .then((doc) => {
        const persName = person(doc, 'legacy');
        expect(persName.attrs, 'the id stays in @key').to.have.property('key', 'legacy-id2');
        expect(persName.attrs, 'no @ref is added').to.not.have.property('ref');
      });
  });

  it("leaves a convention-B annotation's @ref untouched when only @key changes", () => {
    nodeIdOf("//tei:text/tei:body/tei:p[@*[local-name()='id']='refstyle']/tei:persName")
      .then((nodeId) => modify(nodeId, { ref: 'ref-style-id', key: 'New-Label' }))
      .then((doc) => {
        const persName = person(doc, 'refstyle');
        expect(persName.attrs, 'the id stays in @ref').to.have.property('ref', 'ref-style-id');
        expect(persName.attrs, 'the label is updated in @key').to.have.property('key', 'New-Label');
      });
  });

  it('leaves a URI in @ref alone', () => {
    nodeIdOf("//tei:text/tei:body/tei:p[@*[local-name()='id']='uriref']/tei:persName")
      .then((nodeId) => modify(nodeId, { ref: 'http://d-nb.info/gnd/118559796' }))
      .then((doc) => {
        const persName = person(doc, 'uriref');
        expect(persName.attrs).to.deep.eq({ ref: 'http://d-nb.info/gnd/118559796' });
      });
  });

  it('counts occurrences of either convention', () => {
    // The editor asks for occurrence counts with a candidate's id (see
    // rapi/annotations.js findOther()); both an @key-only and an @ref-style span must be
    // counted, whichever convention this app itself writes.
    for (const [id, expected] of [
      ['legacy-id', 1],
      ['ref-style-id', 1],
      ['http://d-nb.info/gnd/118559796', 1],
    ]) {
      cy.request({
        method: 'POST',
        url: `/api/annotations/occurrences?register=person&id=${encodeURIComponent(id)}`,
        failOnStatusCode: false,
      }).then(({ status, body }) => {
        expect(status, `${id}: ${JSON.stringify(body).slice(0, 200)}`).to.eq(200);
        expect(body, `occurrences of ${id}`).to.have.property(id, expected);
      });
    }
  });
});

describe('entity id attributes: configuration is one knob, derived consistently', () => {
  const generatedConfigPath = `${appRoot}/modules/annotations/tei-annotation-config.xqm`;
  // A page that renders the editor through annotate-tei.html; any document will do.
  const editorPageUrl =
    '/sermons/27004.xml?template=annotate-tei.html&odd=annotations&view=single';
  const auth = { username: 'tei', password: 'simple' };

  // The app's own resolved config: context.json is where Jinks merges the profile defaults
  // with this app's own config.json (the app's config.json itself only holds what the app
  // explicitly declares).
  const readContext = () =>
    readText(`${appRoot}/context.json`).then((source) => JSON.parse(source));

  // The *rendered* editor page: the page template keeps its [[ ... ]] interpolations on disk
  // (templates are expanded per request), so only the served HTML shows the resolved values.
  const editorAttributes = () =>
    cy
      .request({ url: editorPageUrl, auth })
      .its('body')
      .then((html) => {
        const doc = new DOMParser().parseFromString(String(html), 'text/html');
        const view = doc.querySelector('pb-view-annotate');
        expect(view, 'pb-view-annotate in the rendered editor page').to.not.be.null;
        const lookup = doc.querySelector('pb-authority-lookup');
        expect(lookup, 'pb-authority-lookup in the rendered editor page').to.not.be.null;
        const person = doc.querySelector('pb-authority[name="person"]');
        expect(person, 'the person authority in the rendered editor page').to.not.be.null;
        const term = doc.querySelector('pb-authority[name="term"]');
        expect(term, 'the term authority in the rendered editor page').to.not.be.null;
        const nestedService = person.querySelector('pb-authority[connector="ReconciliationService"]');
        const nestedGnd = person.querySelector('pb-authority[connector="GND"]');
        return {
          key: view.getAttribute('key'),
          label: view.getAttribute('label'),
          lookupKey: lookup.getAttribute('key'),
          lookupLabel: lookup.getAttribute('label'),
          personFields: person.getAttribute('fields'),
          termFields: term.getAttribute('fields'),
          nestedServiceFields: nestedService && nestedService.getAttribute('fields'),
          nestedGndFields: nestedGnd && nestedGnd.getAttribute('fields'),
        };
      });

  beforeEach(() => {
    cy.login();
  });

  // The value is used in four independent places - the app config (context.json), the
  // generated server module (occurrence lookups), the rendered editor page
  // (pb-view-annotate's own reading of an existing span) and pb-authority-lookup, which hands
  // it to the connectors so their `fields` mapping does not have to repeat it. They must not
  // drift apart, and the label attribute is derived from the id attribute rather than
  // configured per page.
  it('the id attribute is the same in context.json, the generated config module and the page', () => {
    readContext().then((configured) => {
      const expected = configured.features.annotate.configs.tei.key;
      expect(expected, 'features.annotate.configs.tei.key is configured').to.be.a('string');

      cy.then(() => readText(generatedConfigPath)).then((source) => {
        const match = source.match(/reference-key\s*:=\s*'([^']*)'/);
        expect(match, `reference-key declaration in ${generatedConfigPath}`).to.not.be.null;
        expect(match[1], 'server module agrees with config.json').to.eq(expected);
      });

      editorAttributes().then((attributes) => {
        expect(attributes.key, 'pb-view-annotate @key on the rendered page').to.eq(expected);
      });
    });
  });

  it('derives the label attribute from the id attribute and hands the pair to the connectors', () => {
    // key="key" (legacy) => no label attribute at all; key=<anything else> => the label goes
    // into @key. An explicit `label` may override the derivation for exotic combinations.
    readContext().then((configured) => {
      const tei = configured.features.annotate.configs.tei;
      const expectedLabel = tei.label !== undefined ? tei.label : tei.key === 'key' ? '' : 'key';

      editorAttributes().then((attributes) => {
        expect(attributes.label, 'pb-view-annotate @label on the rendered page').to.eq(
          expectedLabel,
        );
        // pb-authority-lookup gets the same pair. Its connectors append the identity pair to
        // their own `fields` mapping only if that mapping does not name an `id`/`label` source
        // (see Registry.effectiveFields), so the mapping cannot drift from what the editor and
        // the server module write.
        expect(attributes.lookupKey, 'pb-authority-lookup @key').to.eq(tei.key);
        expect(attributes.lookupLabel, 'pb-authority-lookup @label').to.eq(expectedLabel);
        // The shipped template declares *extras* only, identically in both conventions: the
        // match's own external URL for every type, the GND id for persons, and the authority a
        // match came from (`source=connector`, see the template's own comment) - one pair is
        // added to the respective connector (nested connectors included).
        expect(attributes.personFields, 'person connector declares extras only').to.eq(
          'link=link,gnd=extend:gnd,source=connector',
        );
        expect(attributes.termFields, 'term connector declares extras only').to.eq(
          'link=link,source=connector',
        );
        // ... while the person wrapper's nested connectors each declare what only their own
        // authority can supply, from the property id it actually uses: the wrapper merges the
        // result (see Custom.buildProperties). Both are `extend:` sources, so nothing is read
        // off the candidate itself and an empty value writes no attribute at all.
        expect(
          attributes.nestedServiceFields,
          'the nested reconciliation service maps its own property id',
        ).to.eq('role=extend:occupation');
        expect(
          attributes.nestedGndFields,
          'the nested GND connector maps lobid\'s property id',
        ).to.eq('role=extend:profession');
      });
    });
  });
});
