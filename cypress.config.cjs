const { defineConfig } = require('cypress');
const glob = require('glob');

module.exports = defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      on('task', {
        findFiles({ pattern }) {
          // Use glob.sync to get the files synchronously
          return glob.sync(pattern, { nodir: true });
        },
        readText(path) {
          return require('fs').readFileSync(path, 'utf8');
        }
      });
      return config;
    },
    baseUrl: 'http://localhost:8080/exist/apps/jinks',
    // Generating an app is not a quick request: `POST /api/generator?overwrite=all` copies the
    // files of every profile the app extends (base10 alone is thousands of resources) into the
    // temp collection and compiles the ODDs, and the following `/deploy` step does it again.
    // Measured on the reference image with `extends: [base10, theme-base10, annotate]`: 32.6s and
    // 32.8s for the generate call, 91s for profile-dependencies.cy.js as a whole - consistently
    // above Cypress's 30s default, which made that spec and profile-versions.cy.js fail with
    // "timed out waiting 30000ms for a response from your server" while the request itself
    // succeeded server-side.
    responseTimeout: 180000,
    viewportWidth: 1280,
    viewportHeight: 720,
    trashAssetsBeforeRuns: true,
    includeShadowDom: true,
    supportFile: 'test/cypress/support/e2e.js', 
    specPattern: 'test/cypress/e2e/**/*.cy.{js,jsx,ts,tsx}',
    screenshotsFolder: 'test/cypress/screenshots',
    videosFolder: 'test/cypress/videos',
    fixturesFolder: 'test/cypress/fixtures',
    downloadsFolder: 'test/cypress/downloads'
  },
});
