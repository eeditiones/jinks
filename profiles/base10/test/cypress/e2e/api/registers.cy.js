// Two behaviours of the register that documents depend on and that only show up end-to-end, so
// they are covered here rather than in test/xqsuite/registers-copy.xqm (which tests the pure
// functions):
//
//  1. /api/register/search/{type} reports *one* external link per hit - the first <ptr> target -
//     because the annotation editor's `link=link` mapping copies it verbatim into @link, and a
//     concatenated <ptr> sequence produced "https://www.geonames.org/undefined" (the client ended
//     up with [url, url] and read the second, missing one). Entries whose identifier is stored as
//     <idno type="GND">/<@xml:id> rather than a <ptr> (every copy made by rapi:create-record) fall
//     back to a derived GND URI, so the register API and the reconciliation profile's own "link"/
//     "gnd" extend properties agree.
//
//  2. base10's teipublisher.odd resolves an entity reference to the register entry even when
//     @key carries a human-readable label and @ref the id - which is exactly how annotate writes
//     annotated spans with its shipped `fields="ref=id,key=label,..."` mapping. The rule used to
//     be `head((@key, @ref))` (@key first), so it took the label slug as if it were an id, failed
//     to resolve it and showed the slug instead of the entity in the reading view's popover.
//
// Uses real demo data (the `demo-data` profile is a required `extends` for these tests, as in
// reconcile.cy.js) plus one generated probe document in data/test/.
describe('registers: links and reference resolution', () => {
  const probeId = 'odd-keyref-probe.xml';
  const slug = 'Thurneysen-Eduard-1888-1974';
  const entityId = 'kbga-actors-403';

  const probe = `<TEI xmlns="http://www.tei-c.org/ns/1.0" xml:id="odd-keyref-probe">
    <teiHeader>
        <fileDesc>
            <titleStmt><title>odd @key/@ref probe</title></titleStmt>
            <publicationStmt><p>test fixture, deleted again in after()</p></publicationStmt>
            <sourceDesc><p>test fixture</p></sourceDesc>
        </fileDesc>
    </teiHeader>
    <text>
        <body>
            <p>label in key, id in ref: <persName key="${slug}" ref="${entityId}">Thurneysen</persName></p>
            <p>id in key: <persName key="${entityId}">Thurneysen</persName></p>
            <p>id in ref: <persName ref="${entityId}">Thurneysen</persName></p>
        </body>
    </text>
</TEI>`;

  before(() => {
    cy.login();
    // Plain PUT rather than cy.uploadXml: that helper's signature differs between base10
    // versions (older: uploadXml(url, filename, xml) multipart POST; newer:
    // uploadXml(path, xml) PUT to /api/document), and this spec must not silently stop
    // creating the fixture when the app was generated from a different profile version.
    cy.request({
      method: 'PUT',
      url: `/api/document/${encodeURIComponent(probeId)}`,
      headers: { 'content-type': 'application/xml' },
      body: probe,
    }).its('status').should('be.oneOf', [200, 201]);
  });

  after(() => {
    cy.request({
      method: 'DELETE',
      url: `/api/document/${encodeURIComponent(probeId)}`,
      failOnStatusCode: false,
    });
  });

  it('reports a single, usable external link for a place with several <ptr>s', () => {
    cy.api('/api/register/search/place?query=Madrid').then(({ status, body }) => {
      expect(status).to.eq(200);
      const madrid = body.find((hit) => hit.id === 'geo-3117735');
      expect(madrid, `search hits: ${JSON.stringify(body)}`).to.exist;
      expect(madrid.link).to.eq('https://www.geonames.org/3117735');
    });
  });

  it('derives a GND link for an entry that stores its id as <idno type="GND">/@xml:id', () => {
    cy.api('/api/register/search/person?query=Sailer').then(({ status, body }) => {
      expect(status).to.eq(200);
      const sailer = body.find((hit) => hit.id === 'gnd-137224435');
      expect(sailer, `search hits: ${JSON.stringify(body)}`).to.exist;
      expect(sailer.link).to.eq('https://d-nb.info/gnd/137224435');
    });
  });

  it('reports no external link for a hand-entered local person', () => {
    cy.api('/api/register/search/person?query=Thurneysen').then(({ status, body }) => {
      expect(status).to.eq(200);
      const local = body.find((hit) => hit.id === entityId);
      expect(local, `search hits: ${JSON.stringify(body)}`).to.exist;
      expect(local.link, 'no external identity').to.eq(null);
    });
  });

  it('resolves a reference whose @key is a label slug and whose @ref is the id', () => {
    cy.api({
      url: `/api/document/${encodeURIComponent(probeId)}/html`,
      qs: { odd: 'teipublisher.odd' },
    }).then(({ status, body }) => {
      expect(status).to.eq(200);
      expect(body, 'the slug must never be resolved as if it were an id').not.to.include(slug);
      expect(body, 'the register entry is rendered into the popover').to.include('Thurneysen, Eduard');
    });
  });

  it('resolves all three ways a document can carry the reference', () => {
    cy.api({
      url: `/api/document/${encodeURIComponent(probeId)}/html`,
      qs: { odd: 'teipublisher.odd' },
    }).then(({ body }) => {
      // @key=slug + @ref=id, @key=id, @ref=id - all must resolve to the register entry, so
      // preferring @ref must not break the older @key-only convention.
      const resolved = body.match(/<template slot="alternate">\s*<h1 class="tei-person/g) || [];
      expect(resolved.length, 'spans resolved to the register entry').to.eq(3);
    });
  });
});
