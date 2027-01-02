describe('profile dependencies [side-effects]', () => {
  const abbrev = 'e2edependencies1'
  const id = `https://e-editiones.org/apps/${abbrev}`

  function cleanupApp() {
    return cy.existQuery(`repo:undeploy('${id}'), repo:remove('${id}')`, { failOnFault: false })
  }

  before(() => {
    cy.loginApi()
    cleanupApp()
  })

  // The cleanup runs as admin and shares its session with the requests below,
  // so log in again. Otherwise parts of the app would be created by admin.
  beforeEach(() => {
    cy.loginApi()
  })

  after(() => {
    cy.loginApi()
    cleanupApp()
  })

  it('records an added dependency in the configuration of the app', () => {
    cy.request({
      method: 'POST',
      url: '/api/generator',
      qs: { overwrite: 'all' },
      body: {
        config: { id, label: 'Dependency Test', extends: ['base10', 'theme-base10', 'annotate'], pkg: { abbrev } },
        resolve: []
      }
    }).its('body.nextStep.action').should('eq', 'DEPLOY')

    cy.request({ method: 'POST', url: `/api/generator/${abbrev}/deploy` }).its('status').should('eq', 200)

    cy.request('/api/configurations').then(({ body }) => {
      const app = body.find((entry) => entry.type === 'installed' && entry.config.id === id)
      expect(app.config.extends).to.deep.equal(['base10', 'theme-base10', 'forms', 'annotate'])
    })
  })
})
