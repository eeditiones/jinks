// Reconciliation API tests (both 0.2 and 1.0-draft) for the `reconcile` profile.
// Uses base10's cy.api() (CORS-clean localhost Origin) and cy.validateSchema()
// (cypress-ajv-schema-validator), and the vendored + bundled reconciliation JSON
// Schemas under test/cypress/fixtures/schemas/{0.2,1.0}.

describe('reconciliation API (1.0-draft, default manifest)', () => {
  let manifestSchema
  let resultSchema

  before(() => {
    cy.fixture('schemas/1.0/manifest.json').then((s) => { manifestSchema = s })
    cy.fixture('schemas/1.0/reconciliation-result-batch.json').then((s) => { resultSchema = s })
  })

  it('GET (no params) returns a schema-valid 1.0-draft manifest', () => {
    cy.api({ url: '/api/reconcile' })
      .validateSchema(manifestSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.versions).to.include('1.0-draft')
        expect(body.view.url).to.match(/\{.*id.*\}/)
      })
  })

  it('POST /api/reconcile/match with a 1.0-draft queries array returns a schema-valid result batch', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }] },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.results).to.be.an('array').with.length(1)
        expect(body.results[0].candidates).to.be.an('array').that.is.not.empty
        expect(body.results[0].candidates[0].name).to.include('Goethe')
        const scores = body.results[0].candidates.map((c) => c.score)
        expect(scores).to.deep.equal([...scores].sort((a, b) => b - a))
      })
  })

  it('POST /api/reconcile (root alias) accepts the same 1.0-draft payload', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ type: 'person', conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }] },
    })
      .validateSchema(resultSchema)
      .its('body.results.0.candidates.0.id')
      .should('be.a', 'string')
  })
})

describe('matching on non-name query conditions (property/id, both spec versions)', () => {
  let resultSchema

  before(() => {
    cy.fixture('schemas/1.0/reconciliation-result-batch.json').then((s) => { resultSchema = s })
  })

  it('a required property condition that fails excludes a same-named candidate', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: {
        queries: [{
          type: 'person',
          conditions: [
            { matchType: 'name', propertyValue: 'Goethe' },
            { matchType: 'property', propertyId: 'gender', propertyValue: 'female', required: true, matchQualifier: 'ExactMatch' },
          ],
        }],
      },
    })
      .validateSchema(resultSchema)
      .its('body.results.0.candidates')
      .should('deep.equal', [])
  })

  it('...but the same required condition, when it actually matches, keeps and boosts the candidate', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: {
        queries: [{
          type: 'person',
          conditions: [
            { matchType: 'name', propertyValue: 'Goethe' },
            { matchType: 'property', propertyId: 'gender', propertyValue: 'male', required: true, matchQualifier: 'ExactMatch' },
          ],
        }],
      },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        const candidate = body.results[0].candidates[0]
        expect(candidate.id).to.eq('kbga-actors-136')
        // ~41.38 (name alone, asserted earlier in this suite) + the flat 20-point
        // boost for the matched required property condition.
        expect(candidate.score).to.be.greaterThan(41.4)
      })
  })

  it('matchType "id" resolves a known entity directly, at score 100', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ conditions: [{ matchType: 'id', propertyValue: 'kbga-actors-136' }] }] },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        const candidate = body.results[0].candidates[0]
        expect(candidate.id).to.eq('kbga-actors-136')
        expect(candidate.score).to.eq(100)
        expect(candidate.match).to.eq(true)
      })
  })

  it('a property-only query with no name condition at all finds an entity purely by its "gnd" property (mirrors the spec\'s own "no query string" example)', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: {
        queries: [{
          type: 'person',
          conditions: [
            { matchType: 'property', propertyId: 'gnd', propertyValue: 'https://d-nb.info/gnd/119442086', matchQualifier: 'ExactMatch' },
          ],
        }],
      },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        const candidates = body.results[0].candidates
        expect(candidates).to.have.length(1)
        expect(candidates[0].id).to.eq('gnd-119442086')
        expect(candidates[0].score).to.be.greaterThan(0)
      })
  })

  it('the same property-condition matching works via 0.2\'s flat "properties" array, not just 1.0-draft "conditions"', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { q0: { properties: [{ pid: 'gnd', v: 'https://d-nb.info/gnd/119442086' }] } },
    }).then(({ status, body }) => {
      expect(status).to.eq(200)
      expect(body.q0.result).to.have.length(1)
      expect(body.q0.result[0].id).to.eq('gnd-119442086')
    })
  })
})

describe('reconciliation API (0.2, ?version=0.2 manifest)', () => {
  let manifestSchema
  let resultSchema

  before(() => {
    cy.fixture('schemas/0.2/manifest.json').then((s) => { manifestSchema = s })
    cy.fixture('schemas/0.2/reconciliation-result-batch.json').then((s) => { resultSchema = s })
  })

  it('GET ?version=0.2 returns a schema-valid 0.2 manifest', () => {
    cy.api({ url: '/api/reconcile', qs: { version: '0.2' } })
      .validateSchema(manifestSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.versions).to.include('0.2')
        expect(body.identifierSpace).to.be.a('string')
        expect(body.schemaSpace).to.be.a('string')
      })
  })

  it('POST a 0.2 query-id-keyed batch returns a schema-valid result batch', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { q0: { query: 'Goethe' } },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body).to.have.property('q0')
        expect(body.q0.result).to.be.an('array').that.is.not.empty
        const scores = body.q0.result.map((c) => c.score)
        expect(scores).to.deep.equal([...scores].sort((a, b) => b - a))
      })
  })

  it('POST a form-urlencoded "queries=<json>" batch (classic 0.2 wire format) also works', () => {
    // The local 0.2 test bench posts application/x-www-form-urlencoded with a
    // "queries" form field, not raw JSON — see reconc:reconcile's form-data branch.
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      form: true,
      body: { queries: JSON.stringify({ q0: { query: 'Goethe' } }) },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.q0.result).to.be.an('array').that.is.not.empty
      })
  })
})

describe('fuzzy / typo-tolerant matching', () => {
  let resultSchema

  before(() => {
    cy.fixture('schemas/1.0/reconciliation-result-batch.json').then((s) => { resultSchema = s })
  })

  it('a misspelled single-token query still finds the right person, with a nonzero score', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ type: 'person', conditions: [{ matchType: 'name', propertyValue: 'Goehte' }] }] },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        const candidates = body.results[0].candidates
        expect(candidates).to.be.an('array').that.is.not.empty
        expect(candidates[0].id).to.eq('kbga-actors-136')
        expect(candidates[0].score).to.be.greaterThan(0)
      })
  })

  it('a batched query returns the same candidates as the same query sent alone (pooling does not change results)', () => {
    const query = { type: 'person', conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [query] },
    }).then(({ body: alone }) => {
      cy.api({
        method: 'POST',
        url: '/api/reconcile/match',
        headers: { 'Content-Type': 'application/json' },
        body: { queries: [query, { type: 'place', conditions: [{ matchType: 'name', propertyValue: 'Madrid' }] }] },
      }).then(({ body: batched }) => {
        expect(batched.results[0].candidates).to.deep.equal(alone.results[0].candidates)
      })
    })
  })
})

describe('suggest services (shape shared by 0.2 and 1.0-draft)', () => {
  let entitySchema
  let propertySchema
  let typeSchema

  before(() => {
    cy.fixture('schemas/1.0/suggest-entities-response.json').then((s) => { entitySchema = s })
    cy.fixture('schemas/1.0/suggest-properties-response.json').then((s) => { propertySchema = s })
    cy.fixture('schemas/1.0/suggest-types-response.json').then((s) => { typeSchema = s })
  })

  it('GET /suggest/entity?prefix=Goethe finds the Goethe person entity', () => {
    cy.api({ url: '/api/reconcile/suggest/entity', qs: { prefix: 'Goethe' } })
      .validateSchema(entitySchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.result.map((r) => r.id)).to.include('kbga-actors-136')
      })
  })

  it('GET /suggest/property?prefix=gen finds the "gender" property', () => {
    cy.api({ url: '/api/reconcile/suggest/property', qs: { prefix: 'gen' } })
      .validateSchema(propertySchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.result.map((r) => r.id)).to.include('gender')
      })
  })

  it('GET /suggest/type?prefix=per finds the "person" type', () => {
    cy.api({ url: '/api/reconcile/suggest/type', qs: { prefix: 'per' } })
      .validateSchema(typeSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.result.map((r) => r.id)).to.include('person')
      })
  })
})

describe('suggest/flyout (0.2 legacy hover preview)', () => {
  it('kind=property returns an escaped <p> with the property name', () => {
    cy.api({ url: '/api/reconcile/suggest/flyout', qs: { kind: 'property', id: 'gnd' } })
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.html).to.eq('<p>GND identifier</p>')
      })
  })

  it('kind=type returns an escaped <p> with the type name', () => {
    cy.api({ url: '/api/reconcile/suggest/flyout', qs: { kind: 'type', id: 'person' } })
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.html).to.eq('<p>Person</p>')
      })
  })

  it('kind=entity returns an escaped <p> with the entity label', () => {
    cy.api({ url: '/api/reconcile/suggest/flyout', qs: { kind: 'entity', id: 'gnd-119442086' } })
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.html).to.include('Dantiscus')
      })
  })

  // Regression test for a real, live-confirmed stored-XSS: reconc:suggest-flyout builds its
  // "html" field via plain string concatenation (not a real element constructor), and its
  // entity branch interpolates reconc:label(...) - text extracted straight from document
  // content (tei:persName), which anyone with document-edit access can influence. This "html"
  // field is embedded directly into the page DOM by clients (OpenRefine's own suggest widget
  // does `.html(data.html)`; this project's own annotate-editor connector does
  // `container.innerHTML = output` on the sibling /preview route's response - see
  // ReconciliationService.info() in tei-publisher-components). Before the fix, a persName
  // containing a literal "<script>" came back completely unescaped in this response.
  describe('escapes document-sourced content (regression, XSS)', () => {
    const personDoc = '/db/apps/tp-reconc/data/registers/persons.xml'
    const targetId = 'gnd-119442086'
    const originalName = 'Dantiscus, Ioannes'
    const payloadName = 'Dantiscus, Ioannes<script>alert(document.domain)</script>'

    function setPersName(value) {
      const query = `
        declare namespace tei="http://www.tei-c.org/ns/1.0";
        let $e := doc("${personDoc}")//tei:person[@xml:id="${targetId}"]/tei:persName[1]
        return (update value $e with "${value.replace(/</g, '&lt;').replace(/>/g, '&gt;')}", "ok")
      `
      return cy.request({
        method: 'POST',
        url: 'http://localhost:8080/exist/rest/db',
        auth: { user: 'admin', password: '' },
        headers: { 'Content-Type': 'application/xml' },
        body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[${query}]]></text></query>`,
        failOnStatusCode: false,
      })
    }

    before(() => setPersName(payloadName))
    after(() => setPersName(originalName))

    it('never reflects a raw <script> tag in the flyout html', () => {
      cy.api({ url: '/api/reconcile/suggest/flyout', qs: { kind: 'entity', id: targetId } })
        .then(({ body }) => {
          expect(body.html).to.not.include('<script>')
          expect(body.html).to.include('&lt;script&gt;')
        })
    })
  })
})

// Regression tests for a real bug: these "limit" query parameters used to be declared
// "type": "integer" in the OpenAPI spec, so roaster's own parameter-casting middleware
// (parameters.xql) called xs:integer() on the raw value with no try/catch *before* the
// handler ever ran - a non-numeric "limit" 500'd with an internal module path/line leaked
// in the response body instead of a clean fallback. Now declared "type": "string" and
// parsed leniently via reconc:safe-limit, matching how the POST body's own "limit" field
// (never roaster-typed) already worked.
describe('the "limit" query parameter degrades gracefully on every route that has one', () => {
  ['suggest/entity', 'suggest/property', 'suggest/type'].forEach((route) => {
    it(`GET /${route}?limit=abc falls back to the default instead of a 500`, () => {
      cy.api({ url: `/api/reconcile/${route}`, qs: { prefix: 'a', limit: 'abc' } })
        .then(({ status, body }) => {
          expect(status).to.eq(200)
          expect(body.result).to.be.an('array')
        })
    })
  })

  it('GET /extend/propose?limit=abc falls back to the default instead of a 500', () => {
    cy.api({ url: '/api/reconcile/extend/propose', qs: { type: 'person', limit: 'abc' } })
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.limit).to.eq(20)
        expect(body.properties.length).to.be.greaterThan(0)
      })
  })

  it('GET /extend/propose?limit=<huge> is clamped to MAX_LIMIT, not echoed verbatim', () => {
    cy.api({ url: '/api/reconcile/extend/propose', qs: { type: 'person', limit: '99999999999999999999' } })
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.limit).to.eq(1000)
      })
  })
})

describe('preview and view services', () => {
  it('GET /preview?id=... returns an HTML fragment mentioning the entity', () => {
    cy.api({ url: '/api/reconcile/preview', qs: { id: 'kbga-actors-136' } })
      .then(({ status, headers, body }) => {
        expect(status).to.eq(200)
        expect(headers['content-type']).to.include('text/html')
        expect(body).to.include('Goethe')
      })
  })

  // The register-overview ODD transform's own link to the entity's registers page
  // is relative (href="people/<id>"), which only resolves correctly if the preview
  // HTML is rendered as its own document at that exact path. It isn't: the
  // annotate-editor client fetches this HTML and injects it into an existing page's
  // DOM via innerHTML (tei-publisher-components' ReconciliationService.info()), so
  // a relative link resolves against whatever page happens to have the preview
  // open, e.g. ".../sermons/people/<id>" for a preview opened from a sermon
  // document. reconc:absolutize-links rewrites every link before it goes out.
  it('the entity link in the preview is absolute, not resolved against whatever page embeds it', () => {
    cy.api({ url: '/api/reconcile/preview', qs: { id: 'kbga-actors-136' } })
      .then(({ body }) => {
        const hrefs = [...body.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
        expect(hrefs.length, 'at least one link in the preview').to.be.greaterThan(0)
        hrefs.forEach((href) => {
          expect(href, `href "${href}" should be absolute`).to.match(/^([a-z]+:|#)/i)
        })
        expect(body).to.include('/people/kbga-actors-136')
      })
  })

  it('lists every configured property with a real value for the entity, not just the register-overview transform', () => {
    cy.api({ url: '/api/reconcile/preview', qs: { id: 'kbga-actors-27' } })
      .then(({ body }) => {
        expect(body).to.include('Gender')
        expect(body).to.include('male')
        expect(body).to.include('Biographical note')
      })
  })

  it('renders a property whose value looks like an image as an <img>, not as text', () => {
    cy.api({ url: '/api/reconcile/preview', qs: { id: 'kbga-actors-27' } })
      .then(({ body }) => {
        expect(body).to.include('Portrait')
        expect(body).to.match(/<img[^>]+src="data:image\/svg\+xml;base64,/)
      })
  })

  it('GET /entity/{id} redirects to the real registers page for a person', () => {
    cy.api({ url: '/api/reconcile/entity/kbga-actors-136', followRedirect: false })
      .then(({ status, headers }) => {
        expect(status).to.eq(303)
        expect(headers.location).to.include('/people/kbga-actors-136')
      })
  })
})

describe('data extension (1.0-draft)', () => {
  let responseSchema
  let proposalSchema

  before(() => {
    cy.fixture('schemas/1.0/data-extension-response.json').then((s) => { responseSchema = s })
    cy.fixture('schemas/1.0/data-extension-property-proposal.json').then((s) => { proposalSchema = s })
  })

  it('POST /extend with a schema-valid query returns a schema-valid 1.0-draft response', () => {
    const query = { ids: ['kbga-actors-136'], properties: [{ id: 'gender' }] }
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: query,
    })
      .validateSchema(responseSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.rows).to.be.an('array').with.length(1)
        expect(body.rows[0].id).to.eq('kbga-actors-136')
        expect(body.rows[0].properties[0].values[0].str).to.eq('male')
      })
  })

  it('GET /api/reconcile?extend=... (classic convention) also returns a 1.0-draft response', () => {
    const query = { ids: ['kbga-actors-136'], properties: [{ id: 'gender' }] }
    cy.api({ url: '/api/reconcile', qs: { extend: JSON.stringify(query) } })
      .validateSchema(responseSchema)
      .its('body.rows.0.properties.0.values.0.str')
      .should('eq', 'male')
  })

  it('GET /extend/propose?type=person proposes the person property catalog', () => {
    cy.api({ url: '/api/reconcile/extend/propose', qs: { type: 'person' } })
      .validateSchema(proposalSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.properties.map((p) => p.id)).to.include('gender')
        // "link" is what annotate's shipped `fields="...,link=link"` mapping reads, and it is
        // derived from identifiers already in the register entry - so it must be proposed.
        expect(body.properties.map((p) => p.id)).to.include('link')
      })
  })

  it('GET /extend/propose proposes a "link" property for every default type', () => {
    const types = ['person', 'place', 'organization', 'work']
    types.forEach((type) => {
      cy.api({ url: '/api/reconcile/extend/propose', qs: { type } })
        .validateSchema(proposalSchema)
        .then(({ body }) => {
          expect(body.properties.map((p) => p.id), `${type} properties`).to.include('link')
        })
    })
  })

  it('POST /extend resolves the link of a GND-sourced person from its own id, without fetching anything', () => {
    const query = { ids: ['gnd-119442086'], properties: [{ id: 'link' }] }
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: query,
    })
      .validateSchema(responseSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.rows[0].properties[0].values[0].str).to.eq('https://d-nb.info/gnd/119442086')
      })
  })

  it('POST /extend returns no link for a hand-entered local person with no external identity', () => {
    const query = { ids: ['kbga-actors-403'], properties: [{ id: 'link' }] }
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: query,
    })
      .validateSchema(responseSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.rows[0].properties[0].values).to.deep.eq([])
      })
  })

  it('POST /extend resolves external-identifier properties (gnd, occupation) for a GND-sourced person', () => {
    const query = { ids: ['gnd-119442086'], properties: [{ id: 'gnd' }, { id: 'occupation' }] }
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: query,
    })
      .validateSchema(responseSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        const [gnd, occupation] = body.rows[0].properties
        expect(gnd.values[0].str).to.eq('https://d-nb.info/gnd/119442086')
        expect(occupation.values.map((v) => v.str)).to.include('Bischof')
      })
  })

  it('POST /extend resolves geonames/wikidata properties for a place, and a work\'s gnd property is scoped independently from a person\'s', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: { ids: ['dantiscus-0000001'], properties: [{ id: 'geonames' }, { id: 'wikidata' }] },
    })
      .validateSchema(responseSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        const [geonames, wikidata] = body.rows[0].properties
        expect(geonames.values[0].str).to.match(/^https:\/\/www\.geonames\.org\//)
        expect(wikidata.values[0].str).to.match(/^https:\/\/www\.wikidata\.org\//)
      })

    // "gnd" is defined on both "person" and "work" with different extractors (idno
    // vs @xml:id) — this must resolve against the entity's own actual type, not
    // whichever type happens to define "gnd" first (a real bug caught during
    // development: reconc:property-by-id's global-by-id lookup picked the wrong
    // type's extractor).
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: { ids: ['gnd-4211173-0'], properties: [{ id: 'gnd' }] },
    })
      .validateSchema(responseSchema)
      .its('body.rows.0.properties.0.values.0.str')
      .should('eq', 'https://d-nb.info/gnd/4211173-0')
  })
})

describe('data extension (0.2)', () => {
  let responseSchema

  before(() => {
    cy.fixture('schemas/0.2/data-extension-response.json').then((s) => { responseSchema = s })
  })

  it('POST /extend?version=0.2 returns a schema-valid 0.2 (id-keyed) response', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      qs: { version: '0.2' },
      headers: { 'Content-Type': 'application/json' },
      body: { ids: ['kbga-actors-136'], properties: [{ id: 'gender' }] },
    })
      .validateSchema(responseSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.rows['kbga-actors-136'].gender[0].str).to.eq('male')
      })
  })
})

describe('request-size caps (production hardening)', () => {
  let resultSchema
  let extendResponseSchema

  before(() => {
    cy.fixture('schemas/1.0/reconciliation-result-batch.json').then((s) => { resultSchema = s })
    cy.fixture('schemas/1.0/data-extension-response.json').then((s) => { extendResponseSchema = s })
  })

  it('POST /api/reconcile rejects a batch over MAX_BATCH_SIZE with 400 (1.0-draft shape)', () => {
    const queries = Array.from({ length: 501 }, () => ({ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }))
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries },
      failOnStatusCode: false,
    }).its('status').should('eq', 400)
  })

  it('POST /api/reconcile rejects a batch over MAX_BATCH_SIZE with 400 (0.2 shape)', () => {
    const queries = {}
    for (let i = 0; i < 501; i++) queries['q' + i] = { query: 'Goethe' }
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries },
      failOnStatusCode: false,
    }).its('status').should('eq', 400)
  })

  it('a batch within MAX_BATCH_SIZE still succeeds', () => {
    const queries = Array.from({ length: 10 }, () => ({ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }))
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.results).to.have.length(10)
      })
  })

  it('POST /extend rejects a request over MAX_EXTEND_IDS with 400', () => {
    const ids = Array.from({ length: 501 }, (_, i) => 'id' + i)
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: { ids, properties: [{ id: 'gender' }] },
      failOnStatusCode: false,
    }).its('status').should('eq', 400)
  })

  it('POST /extend rejects a request over MAX_EXTEND_PROPERTIES with 400', () => {
    const properties = Array.from({ length: 101 }, (_, i) => ({ id: 'p' + i }))
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: { ids: ['kbga-actors-136'], properties },
      failOnStatusCode: false,
    }).its('status').should('eq', 400)
  })

  it('a normal /extend request stays unaffected by the new caps', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json' },
      body: { ids: ['kbga-actors-136'], properties: [{ id: 'gender' }] },
    })
      .validateSchema(extendResponseSchema)
      .its('status')
      .should('eq', 200)
  })

  it('an over-large "limit" is clamped rather than rejected or crashing the server', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }], limit: 999999999 }] },
    })
      .validateSchema(resultSchema)
      .its('status')
      .should('eq', 200)
  })
})

// Regression coverage for a real OpenRefine run against this server that produced
// 5 matches / 88 errors on a ~93-row column (see README_MANUAL_TESTING.md). Root
// cause: a single malformed entry anywhere in a batch (a blank cell serialized as
// JSON null, or any non-object value) either crashed the *entire* HTTP request
// with a 500, or — for the 1.0-draft array shape specifically — silently vanished
// during array unboxing, shortening "results" and shifting every later query's
// answer out of position. That exact mismatch is what OpenRefine's own
// batch-shape check reports as "No. of recon objects was less than no. of jobs".
describe('malformed batch entries do not crash or misalign the batch (OpenRefine hardening)', () => {
  let resultSchema

  before(() => {
    cy.fixture('schemas/1.0/reconciliation-result-batch.json').then((s) => { resultSchema = s })
  })

  it('1.0-draft: a null entry in "queries" keeps every other query at its correct position', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: {
        queries: [
          { type: 'person', conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] },
          null,
          { type: 'person', conditions: [{ matchType: 'name', propertyValue: 'Schiller' }] },
        ],
      },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.results).to.have.length(3)
        // position 0 (Goethe) must still resolve to the real Goethe entity, not
        // be shifted by the null in between it and the Schiller query.
        expect(body.results[0].candidates[0].id).to.eq('kbga-actors-136')
        expect(body.results[1].candidates).to.have.length(0)
      })
  })

  it('1.0-draft: a non-object (scalar) entry in "queries" degrades to zero candidates instead of a 500', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: {
        queries: [
          { type: 'person', conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] },
          'Schiller',
        ],
      },
    })
      .validateSchema(resultSchema)
      .then(({ status, body }) => {
        expect(status).to.eq(200)
        expect(body.results).to.have.length(2)
        expect(body.results[1].candidates).to.have.length(0)
      })
  })

  it('0.2: a null value for a query key keeps every key in the response, without a 500', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: { q0: { query: 'Goethe' }, q1: null } },
    }).then(({ status, body }) => {
      expect(status).to.eq(200)
      expect(Object.keys(body)).to.have.length(2)
      expect(body.q1.result).to.have.length(0)
    })
  })

  it('0.2: a non-object (scalar) value for a query key degrades gracefully, without a 500', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: { q0: { query: 'Goethe' }, q1: 'Schiller' } },
    }).then(({ status, body }) => {
      expect(status).to.eq(200)
      expect(Object.keys(body)).to.have.length(2)
      expect(body.q1.result).to.have.length(0)
    })
  })

  it('a non-numeric "limit" falls back to the default instead of crashing with a 500', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ type: 'person', limit: 'abc', conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }] },
    })
      .validateSchema(resultSchema)
      .its('status')
      .should('eq', 200)
  })
})

// Version negotiation (1.0-draft spec, "Version Negotiation" — reconciliation-api/specs #78)
// and the matchType rules (reconciliation-api/specs #201). The unit-level rules of
// reconc:negotiate-accept are covered by test/xqsuite/reconcile-negotiation.xqm; what is
// checked here is the wire behavior: chosen version, Content-Type, Vary/Link/
// Reconciliation-Version headers and the 406/422 status codes.
describe('version negotiation (1.0-draft "Version Negotiation", #78)', () => {
  let manifest10
  let manifest02
  let resultSchema

  const v1 = 'application/reconciliation.v1+json'
  const v02 = 'application/reconciliation.v0.2+json'

  before(() => {
    cy.fixture('schemas/1.0/manifest.json').then((s) => { manifest10 = s })
    cy.fixture('schemas/0.2/manifest.json').then((s) => { manifest02 = s })
    cy.fixture('schemas/1.0/reconciliation-result-batch.json').then((s) => { resultSchema = s })
  })

  it('Accept: .../v1+json selects the 1.0-draft manifest and labels the response with it', () => {
    cy.api({ url: '/api/reconcile', headers: { Accept: v1 } })
      .validateSchema(manifest10)
      .then(({ status, headers, body }) => {
        expect(status).to.eq(200)
        expect(headers['content-type']).to.include(v1)
        expect(headers['reconciliation-version']).to.eq('1.0')
        expect(headers['vary']).to.include('Accept')
        expect(headers['link']).to.include('rel="profile"')
        // The manifest describes the *endpoint*, which serves both versions.
        expect(body.versions).to.include.members(['0.2', '1.0-draft'])
      })
  })

  it('Accept: .../v0.2+json selects the 0.2 manifest instead', () => {
    cy.api({ url: '/api/reconcile', headers: { Accept: v02 } })
      .validateSchema(manifest02)
      .then(({ status, headers, body }) => {
        expect(status).to.eq(200)
        expect(headers['content-type']).to.include(v02)
        expect(headers['reconciliation-version']).to.eq('0.2')
        expect(headers['link']).to.include('/specs/0.2/')
        expect(body.identifierSpace).to.be.a('string')
        expect(body.schemaSpace).to.be.a('string')
      })
  })

  it('q-factors decide between two acceptable variants (not their order)', () => {
    cy.api({ url: '/api/reconcile', headers: { Accept: `${v02};q=0.5, ${v1};q=0.9` } })
      .validateSchema(manifest10)
      .then(({ headers }) => {
        expect(headers['content-type']).to.include(v1)
      })
  })

  it('only an unsupported variant is 406 with a body listing the supported media types', () => {
    cy.api({
      url: '/api/reconcile',
      headers: { Accept: 'application/reconciliation.v1.1+json' },
      failOnStatusCode: false,
    }).then(({ status, body }) => {
      expect(status).to.eq(406)
      expect(body.error).to.eq('not_acceptable')
      expect(body.supported).to.include.members([v02, v1])
    })
  })

  it('asking explicitly for application/json keeps that media type, with Vary: Accept', () => {
    cy.api({ url: '/api/reconcile', headers: { Accept: 'application/json' } })
      .validateSchema(manifest10)
      .then(({ status, headers }) => {
        expect(status).to.eq(200)
        expect(headers['content-type']).to.match(/^application\/json/)
        expect(headers['vary']).to.include('Accept')
      })
  })

  it('?version=0.2 still selects 0.2 when Accept names no reconciliation media type', () => {
    cy.api({ url: '/api/reconcile', qs: { version: '0.2' }, headers: { Accept: '*/*' } })
      .validateSchema(manifest02)
      .then(({ headers }) => {
        expect(headers['content-type']).to.include(v02)
      })
  })

  it('an explicit reconciliation Accept overrides a conflicting ?version=', () => {
    cy.api({ url: '/api/reconcile', qs: { version: '0.2' }, headers: { Accept: v1 } })
      .validateSchema(manifest10)
      .its('status')
      .should('eq', 200)
  })

  it('POST /match echoes the negotiated 1.0-draft media type on the result batch', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json', Accept: v1 },
      body: { queries: [{ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }] },
    })
      .validateSchema(resultSchema)
      .then(({ headers, body }) => {
        expect(headers['content-type']).to.include(v1)
        expect(body.results[0].candidates).to.not.be.empty
      })
  })

  it('POST /match: a 0.2-shaped batch negotiated as 0.2 gets the 0.2 media type', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json', Accept: v02 },
      body: { q0: { query: 'Goethe' } },
      failOnStatusCode: false,
    }).then(({ status, headers, body }) => {
      expect(status).to.eq(200)
      expect(headers['content-type']).to.include(v02)
      expect(body.q0.result).to.be.an('array').that.is.not.empty
    })
  })

  it('POST /match: a body contradicting the negotiated version is labelled application/json, not mislabelled', () => {
    // A 1.0-draft queries array negotiated as v0.2: the result shape necessarily follows the
    // request body (that is what determines how the queries are parsed), so the response must
    // not claim to be a 0.2 representation.
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json', Accept: v02 },
      body: { queries: [{ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }] },
    }).then(({ status, headers, body }) => {
      expect(status).to.eq(200)
      expect(headers['content-type']).to.match(/^application\/json/)
      expect(body.results).to.be.an('array')
    })
  })

  it('a request may mirror the negotiated media type in its own Content-Type', () => {
    // Structured syntax suffix types (RFC 6839) are parsed exactly like application/json, so a
    // client that echoes the representation type it is asking for is not rejected with 400.
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': v1, Accept: v1 },
      body: { queries: [{ conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] }] },
    })
      .validateSchema(resultSchema)
      .then(({ status, headers, body }) => {
        expect(status).to.eq(200)
        expect(headers['content-type']).to.include(v1)
        expect(body.results[0].candidates).to.not.be.empty
      })
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': `${v02}; charset=utf-8`, Accept: v02 },
      body: { q0: { query: 'Goethe' } },
    }).then(({ status, headers, body }) => {
      expect(status).to.eq(200)
      expect(headers['content-type']).to.include(v02)
      expect(body.q0.result).to.be.an('array').that.is.not.empty
    })
  })

  it('suggest services negotiate the media type as well', () => {
    cy.api({ url: '/api/reconcile/suggest/entity', qs: { prefix: 'Goethe' }, headers: { Accept: v02 } })
      .then(({ status, headers, body }) => {
        expect(status).to.eq(200)
        expect(headers['content-type']).to.include(v02)
        expect(body.result).to.be.an('array').that.is.not.empty
      })
  })

  it('data extension: response shape and media type follow the negotiated version', () => {
    const query = { ids: ['kbga-actors-136'], properties: [{ id: 'gender' }] }
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json', Accept: v02 },
      body: query,
    }).then(({ status, headers, body }) => {
      expect(status).to.eq(200)
      expect(headers['content-type']).to.include(v02)
      expect(body.rows).to.be.an('object')
      expect(body.rows['kbga-actors-136'].gender[0].str).to.eq('male')
    })
    cy.api({
      method: 'POST',
      url: '/api/reconcile/extend',
      headers: { 'Content-Type': 'application/json', Accept: v1 },
      body: query,
    }).then(({ headers, body }) => {
      expect(headers['content-type']).to.include(v1)
      expect(body.rows).to.be.an('array')
      expect(body.rows[0].id).to.eq('kbga-actors-136')
    })
  })
})

describe('unsupported matchType conditions (#201)', () => {
  before(() => {
    cy.fixture('schemas/1.0/reconciliation-query-batch.json').then((s) => {
      // Sanity check the spec's own enum: "fuzzy" is not a valid matchType, so the request
      // below is exactly the "service does not support this condition" case.
      expect(s.properties.queries.items.properties.conditions.items.properties.matchType.enum)
        .to.have.members(['name', 'id', 'property'])
    })
  })

  it('a 1.0-draft condition with an unknown matchType is 422, naming the unsupported value', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json', Accept: 'application/reconciliation.v1+json' },
      body: { queries: [{ conditions: [{ matchType: 'fuzzy', propertyValue: 'Goethe' }] }] },
      failOnStatusCode: false,
    }).then(({ status, body }) => {
      expect(status).to.eq(422)
      expect(body.unsupportedMatchTypes).to.include('fuzzy')
      expect(body.supportedMatchTypes).to.have.members(['name', 'id', 'property'])
    })
  })

  it('a condition without any matchType is rejected the same way instead of silently matching nothing', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: { queries: [{ conditions: [{ propertyValue: 'Goethe' }] }] },
      failOnStatusCode: false,
    }).then(({ status, body }) => {
      expect(status).to.eq(422)
      expect(body.unsupportedMatchTypes).to.include('(missing)')
    })
  })

  it('404/422 do not swallow the supported matchTypes: name, id and property all still match', () => {
    cy.api({
      method: 'POST',
      url: '/api/reconcile/match',
      headers: { 'Content-Type': 'application/json' },
      body: {
        queries: [
          { conditions: [{ matchType: 'name', propertyValue: 'Goethe' }] },
          { conditions: [{ matchType: 'id', propertyValue: 'kbga-actors-136' }] },
          { conditions: [{ matchType: 'property', propertyId: 'gender', propertyValue: 'female', required: true }] },
        ],
      },
    }).then(({ status, body }) => {
      expect(status).to.eq(200)
      expect(body.results).to.have.length(3)
      body.results.forEach((r) => expect(r.candidates).to.be.an('array'))
    })
  })
})

// The OpenAPI document is the profile's own contract documentation. roaster does not
// schema-validate JSON request bodies, so nothing at runtime keeps it in sync with what the
// handlers actually accept and return -- these assertions do.
describe('route matching (a route must match the whole path, not just its start)', () => {
  // Regression guard, not a stylistic one. roaster's route regex used to be unanchored, so any
  // path merely *starting* with a declared route answered with that route's response
  // (eeditiones/roaster#122); upstream fixed it in 2.1.1. Installing a newer roaster next to the
  // one the base image bundles is silently ineffective - eXist keeps resolving the module URI to
  // the bundled version - and that combination made this app answer /api/reconcile/v0.2 with the
  // manifest instead of "no such route". Hence a behavioural assertion here rather than only a
  // note in the release history.
  const unmatched = ['/api/reconcile/v0.2', '/api/reconcile/nonexistent/xyz', '/api/reconcilexx']

  it('does not answer paths that merely start with a declared route', () => {
    unmatched.forEach((url) => {
      cy.request({ url, failOnStatusCode: false }).then(({ status, headers, body }) => {
        const type = headers['content-type'] || ''
        expect(type, `${url} must not be answered by the manifest route`).not.to.match(
          /reconciliation\.v1\+json/
        )
        if (status === 200) {
          // the app's own HTML error page: no route matched, so no manifest body either
          expect(type, url).to.match(/text\/html/)
          expect(body, url).to.not.include('"versions"')
        }
      })
    })
  })

  it('still accepts a trailing slash on a declared route', () => {
    cy.request({ url: '/api/reconcile/' }).then(({ status, body }) => {
      expect(status).to.eq(200)
      expect(body.versions).to.include('1.0-draft')
    })
  })
})

describe('the OpenAPI document describes the negotiated protocol surface', () => {
  const v1 = 'application/reconciliation.v1+json'
  const v02 = 'application/reconciliation.v0.2+json'
  // baseUrl is .../exist/apps/<abbrev>; the deployed profile source sits in the REST tree.
  const specUrl = Cypress.config('baseUrl').replace('/exist/apps/', '/exist/rest/db/apps/') + '/modules/reconcile-api.json'
  let doc

  const operations = () =>
    Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([method]) => method !== 'parameters')
        .map(([method, op]) => ({ path, method, op, pathParameters: item.parameters || [] }))
    )
  const jsonOperations = () =>
    operations().filter(({ op }) =>
      Object.keys(op.responses['200'].content).some((type) => type.includes('json'))
    )

  before(() => {
    cy.request(specUrl).its('body').then((body) => {
      doc = body
    })
  })

  it('documents an Accept header parameter on every JSON route', () => {
    const ops = jsonOperations()
    expect(ops.length).to.be.greaterThan(5)
    ops.forEach(({ path, method, op, pathParameters }) => {
      const names = [...pathParameters, ...(op.parameters || [])].map((p) => p.name)
      expect(names, `${method.toUpperCase()} ${path}`).to.include('Accept')
    })
  })

  it('lists the negotiated media types on every JSON 200 response', () => {
    jsonOperations().forEach(({ path, method, op }) => {
      const types = Object.keys(op.responses['200'].content)
      expect(types, `${method.toUpperCase()} ${path}`).to.include.members([v1, v02])
    })
  })

  it('allows a client to post the negotiated media type as its own Content-Type', () => {
    const posts = operations().filter(({ op }) => op.requestBody?.content)
    expect(posts.length).to.be.greaterThan(2)
    posts.forEach(({ path, method, op }) => {
      const types = Object.keys(op.requestBody.content)
      expect(types, `${method.toUpperCase()} ${path}`).to.include.members([v1, v02])
    })
    // the form-encoded 0.2 conventions stay documented alongside
    ;['/api/reconcile', '/api/reconcile/match'].forEach((path) => {
      expect(Object.keys(doc.paths[path].post.requestBody.content), path).to.include(
        'application/x-www-form-urlencoded'
      )
    })
  })

  it('constrains matchType to the values implemented here, and documents the 422', () => {
    const post = doc.paths['/api/reconcile/match'].post
    const condition = post.requestBody.content['application/json'].schema
      .properties.queries.items.properties.conditions.items
    expect(condition.properties.matchType.enum).to.deep.equal(['name', 'id', 'property'])

    const unprocessable = post.responses['422'].content['application/json'].schema.properties
    expect(unprocessable).to.have.keys('error', 'message', 'unsupportedMatchTypes', 'supportedMatchTypes')
  })
})
