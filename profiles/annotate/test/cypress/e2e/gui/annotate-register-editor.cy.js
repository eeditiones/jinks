// GUI tests for the local register entry editors (pages/annotation/*-editor.html).
//
// These cover what the server-side contract in base10/modules/registers.xql (see
// test/xqsuite/registers-copy.xqm) cannot: that the snapshot an authority copy really is -
// @xml:id/@source/@synced plus the identifiers the connector offered - is actually *visible*
// and *editable* in the editor, and survives a save. The editor is the only place a human can
// correct an identifier after a copy, so a read-only-but-empty identity block or an
// "add identifier" button that inserts nothing into the instance would make the whole
// faithful-snapshot contract useless in practice.
//
// The editors are opened the way the UI opens them - by dispatching `pb-authority-edit-entity`
// on the document (see annotations.js and annotate.html) - rather than by clicking through a
// specific demo annotation, so these tests do not depend on which entity happens to be tagged
// in the demo documents.
//
// Uses a fixture entry created in before() and removed in after(); no demo register data is
// modified.
describe('Register entry editor: snapshot, identifiers and saving', () => {
  const entryId = 'gnd-999000001';
  // The XQuery below addresses the deployed app's own collection; deriving both from baseUrl
  // keeps this spec working in any generated app (a hardcoded /db/apps/tp-reconc silently
  // counts zero entries - and "deletes" nothing - when the suite runs against another one,
  // e.g. CI's tp-reconc-ci).
  const appRoot = new URL(Cypress.config('baseUrl')).pathname.replace('/exist/apps/', '/db/apps/');
  const restRoot = new URL(Cypress.config('baseUrl')).origin + '/exist/rest/db';
  const annotateUrl = '/demo/CIDTC-3823-cortez.xml?template=annotate-tei.html&odd=annotations&view=single';

  const entry = `<person xmlns="http://www.tei-c.org/ns/1.0" xml:id="${entryId}" source="GND" synced="2026-01-02">
    <persName type="main">Editor, Testperson</persName>
    <persName type="sort">Editor, Testperson</persName>
    <idno type="GND">https://d-nb.info/gnd/999000001</idno>
  </person>`;

  // Read an <fx-output>'s rendered value. Fore renders it into the component's shadow root
  // (`#value`), so plain text/CSS assertions on the light DOM would always see an empty
  // element and a test written against that would pass on a completely broken editor.
  const outputText = (el) => (el.shadowRoot ? el.shadowRoot.getElementById('value').textContent.trim() : '');

  const openEditor = (id, type) => {
    cy.window().then((win) => {
      win.document.dispatchEvent(
        new win.CustomEvent('pb-authority-edit-entity', { detail: { id, type } }),
      );
    });
    cy.get('#authority-editor fx-fore', { timeout: 15000 });
    // let the editor's own `ready` action load the entry from /api/register/...
    cy.wait(1500);
  };

  // Remove an entry from one of the register files and prove it is really gone.
  //
  // Two server-side warts shape this (both tracked in TODO.md):
  //  * DELETE /api/register/{id} is a stub - it answers 204 and leaves the entry in place, so a
  //    cleanup built on it is a silent no-op and the fixture accumulates on every run;
  //  * GET /api/register/{id} (one segment) does *not* report absence: for an unknown id it
  //    answers 200 with the blank <type>-NEW template. Only the typed route
  //    /api/register/{type}/{id} answers 404, so that is what the assertion has to use - the
  //    one-segment form would have made this cleanup "pass" against a leaked entry.
  //    (A literal `<type>-NEW` id *always* answers 200 by design - that is how the editor loads
  //    a blank form - which is exactly why a saved entry must not keep its placeholder id.)
  //
  // Basic auth as the app user the spec logs in as; both calls happen at the end of a test or
  // in after(), so they cannot influence what a test itself writes.
  // How many entries with a given id prefix a register file holds. Used to prove that saving a
  // *new* entry adds exactly one record: a form that kept pointing at its placeholder id would
  // add a fresh one on every save (and before the fix below, overwrite the previous one
  // instead), so counting is the observable form of "no duplicate, no overwrite".
  const countEntries = (file, element, prefix) =>
    cy
      .request({
        method: 'POST',
        url: restRoot,
        auth: { username: 'tei', password: 'simple' },
        headers: { 'Content-Type': 'application/xml' },
        body: `<query xmlns="http://exist.sourceforge.net/NS/exist"><text><![CDATA[
          declare namespace tei = "http://www.tei-c.org/ns/1.0";
          count(doc("${appRoot}/data/registers/${file}")//tei:${element}[starts-with(@xml:id, "${prefix}")])
        ]]></text></query>`,
      })
      .then(({ body }) => parseInt(String(body).replace(/<[^>]*>/g, '').trim(), 10));

  const removeEntry = (type, file, element, id) => {
    cy.request({
      method: 'POST',
      url: restRoot,
      auth: { username: 'tei', password: 'simple' },
      headers: { 'Content-Type': 'application/xml' },
      body: `<query xmlns="http://exist.sourceforge.net/NS/exist" wrap="no"><text><![CDATA[
        declare namespace tei = "http://www.tei-c.org/ns/1.0";
        let $doc := doc("${appRoot}/data/registers/${file}")
        let $entry := $doc//tei:${element}[@xml:id = "${id}"]
        return
          if ($entry) then (update delete $entry, "deleted") else "absent"
      ]]></text></query>`,
    })
      .its('status')
      .should('eq', 200);
    cy.request({
      method: 'GET',
      url: `/api/register/${type}/${id}`,
      failOnStatusCode: false,
    })
      .its('status')
      .should('eq', 404);
  };

  beforeEach(() => {
    // A real session, not the basic-auth `auth` option used by the other GUI specs: the
    // editor loads /api/forms/template/* (401 without a session) and saves through
    // /api/register, which are normal application routes and need the app's own login cookie.
    // Done per test because Cypress clears cookies between tests.
    cy.request({
      method: 'POST',
      url: '/api/login',
      form: true,
      body: { user: 'tei', password: 'simple' },
    });
  });

  before(() => {
    cy.request({
      method: 'POST',
      url: '/api/login',
      form: true,
      body: { user: 'tei', password: 'simple' },
    });
    cy.request({
      method: 'PUT',
      url: '/api/register/',
      headers: { 'Content-Type': 'application/xml' },
      body: entry,
    }).its('status').should('eq', 200);
  });

  after(() => {
    removeEntry('person', 'persons.xml', 'person', entryId);
  });

  it('renders all four editors without a model error', () => {
    // Each editor has its own <fx-instance> ids (work-editor.html's is 'default', the others'
    // 'authority-default'), so a group bound to the wrong instance name breaks the whole editor
    // at init time - as an uncaught error, which Cypress reports but which a test asserting only
    // "some element exists" would miss entirely. Opening the -NEW form of every type is the
    // cheapest way to catch that.
    // The place editor embeds a pb-leaflet-map, and this demo app does not ship leaflet
    // (resources/lib/leaflet-src.js is not part of the generated app) - a pre-existing gap,
    // unrelated to the register editor, which surfaces as an uncaught error while the map
    // script loads. Ignore just that one error rather than skipping the place editor.
    cy.on('uncaught:exception', (err) => !/leaflet/i.test(err.message));

    cy.visit(annotateUrl);
    cy.wait(4000);
    ['person', 'place', 'organization', 'work'].forEach((type) => {
      cy.window().then((win) => {
        win.document.dispatchEvent(
          new win.CustomEvent('pb-authority-edit-entity', { detail: { id: '', type } }),
        );
      });
      cy.get('#authority-editor fx-fore', { timeout: 15000 });
      cy.wait(1500);
      cy.get('#authority-editor fx-group#identity', { timeout: 10000 }).should('exist');
      cy.get('#authority-editor').contains('Identifiers');
    });
  });

  it('shows the entry\'s id and where it was copied from', () => {
    cy.visit(annotateUrl);
    cy.wait(4000);
    openEditor(entryId, 'person');

    cy.get('#authority-editor fx-group#identity').within(() => {
      cy.get('fx-output').should(($outputs) => {
        const values = [...$outputs].map(outputText);
        expect(values, 'identity and provenance rows').to.deep.equal([
          entryId,
          'GND',
          '2026-01-02',
        ]);
      });
    });
    // Read-only: the id is what documents reference and what the editor loads by, and the
    // provenance records a fact about the copy, not something to be edited by hand.
    cy.get('#authority-editor fx-group#identity fx-output').each(($output) => {
      expect($output.attr('readonly'), 'fx-output is read-only').to.exist;
    });
  });

  it('lists the copied identifiers and lets the user add another one', () => {
    cy.visit(annotateUrl);
    cy.wait(4000);
    openEditor(entryId, 'person');

    cy.get('#authority-editor fx-repeat#r-idno fx-control input').first().should('have.value', 'GND');
    cy.get('#authority-editor fx-repeat#r-idno fx-control input').last()
      .should('have.value', 'https://d-nb.info/gnd/999000001');

    // second "add" trigger in the Identifiers header is the link/<ptr> one
    cy.get('#authority-editor').contains('Identifiers').parent().find('button').eq(1).click({ force: true });
    cy.wait(500);
    cy.get('#authority-editor fx-repeat#r-ptr').should('have.length', 1);
  });

  it('persists an added identifier when the entry is saved', () => {
    cy.visit(annotateUrl);
    cy.wait(4000);
    openEditor(entryId, 'person');

    cy.get('#authority-editor').contains('Identifiers').parent().find('button').eq(1).click({ force: true });
    cy.wait(500);
    cy.get('#authority-editor fx-repeat#r-ptr fx-control input').first().type('wikidata');
    cy.get('#authority-editor fx-repeat#r-ptr fx-control input').last().type('https://www.wikidata.org/entity/Q1');

    cy.intercept('PUT', '**/api/register/**').as('save');
    // the save trigger is the one whose <fx-call> runs saveAction (it is inside a
    // .saveBtnBottom wrapper in some editors but a bare <fx-trigger> in work-editor.html)
    cy.get('#authority-editor fx-call[action="saveAction"]').first().parent().find('button')
      .first().click({ force: true });
    cy.wait('@save').its('response.statusCode').should('eq', 200);

    // The XML route for a stored entry - note that it answers the blank <type>-NEW template
    // for anything that does not resolve (200, not 404), which is why absence has to be
    // asserted through /api/register/<type>/<id> instead (see removeEntry). For *presence* it
    // is the right route: a template contains none of the identifiers asserted below.
    cy.request(`/api/register/${entryId}`).then(({ body }) => {
      expect(body).to.include('wikidata');
      expect(body).to.include('https://www.wikidata.org/entity/Q1');
      // the pre-existing identifier must not be lost by the round trip
      expect(body).to.include('https://d-nb.info/gnd/999000001');
    });
  });

  it('saves a brand-new entry under its own type', () => {
    cy.visit(annotateUrl);
    cy.wait(4000);
    // empty ref => the editor's `ready` action loads the <type>-NEW template
    openEditor('', 'work');
    cy.get('#authority-editor fx-instance#default').should(($el) => {
      expect($el.get(0).instanceData, 'the -NEW template is a <bibl>').to.exist;
    });

    cy.intercept('PUT', '**/api/register/**').as('save');
    let worksBefore;
    countEntries('works.xml', 'bibl', 'work-').then((count) => {
      worksBefore = count;
    });
    // the save trigger is the one whose <fx-call> runs saveAction (it is inside a
    // .saveBtnBottom wrapper in some editors but a bare <fx-trigger> in work-editor.html)
    cy.get('#authority-editor fx-call[action="saveAction"]').first().parent().find('button')
      .first().click({ force: true });
    // Regression: work-editor.html's save action used to PUT to /api/register/person-NEW
    // (copy/paste from the person editor).
    let createdId;
    cy.wait('@save').then(({ request, response }) => {
      expect(request.url).to.match(/\/api\/register\/work-NEW$/);
      expect(response.statusCode).to.eq(200);
      // Regression: the entry used to be stored under the literal placeholder id `work-NEW`,
      // because rapi:prepare-record only rewrote the id for person and place - so every new
      // work overwrote the previous one and nothing could be reloaded by a real id. It has to
      // come back as `work-<number>` now (pinned in base10's registers-roundtrip.xqm, too).
      const id = (String(response.body).match(/xml:id="([^"]+)"/) || [])[1];
      expect(id, 'the saved work entry has an id').to.be.a('string');
      expect(id, 'the placeholder id was replaced').to.match(/^work-\d+$/);
      createdId = id;
    });

    // Exactly one record was added. Saving also closes the editor (submit-done dispatches
    // `authority-created`, which hands the new id to the annotation form), so a user cannot
    // click save twice on the same new entry - but counting pins the visible property
    // regardless: a new entry must never overwrite an earlier one, and must never leave the
    // placeholder behind as a second record.
    cy.then(() => {
      expect(createdId, 'the created entry is known').to.be.a('string');
      return countEntries('works.xml', 'bibl', 'work-').then((worksAfter) => {
        expect(worksAfter, 'exactly one entry was added').to.eq(worksBefore + 1);
        expect(createdId, 'and it is the one that was added').to.match(/^work-\d+$/);
      });
    });

    cy.then(() => removeEntry('work', 'works.xml', 'bibl', createdId));
  });
});
