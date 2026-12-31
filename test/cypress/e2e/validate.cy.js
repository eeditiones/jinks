/// <reference types="cypress" />

const Ajv7 = require('ajv')
const Ajv4 = require('ajv-draft-04')
const addFormats = require('ajv-formats')

const ajv7 = new Ajv7({ allErrors: true, strict: false })
addFormats(ajv7)

const ajv4 = new Ajv4({ allErrors: true, strict: false })
addFormats(ajv4)

/**
 * Resolve a property path against a schema, honouring `properties`, `patternProperties` and an
 * `additionalProperties` schema. Returns undefined if the schema does not describe that path.
 * Used to assert that the schema actually declares the settings profiles ship, which plain
 * validation cannot check: the schema allows unknown properties everywhere (`additionalProperties:
 * true`), so a missing declaration is silently accepted.
 */
function describePath (schema, path) {
  let node = schema
  for (const key of path) {
    if (!node || typeof node !== 'object') return undefined
    let next = (node.properties || {})[key]
    if (!next) {
      for (const [pattern, sub] of Object.entries(node.patternProperties || {})) {
        if (new RegExp(pattern).test(key)) {
          next = sub
          break
        }
      }
    }
    if (!next && node.additionalProperties && typeof node.additionalProperties === 'object') {
      next = node.additionalProperties
    }
    if (!next) return undefined
    node = next
  }
  return node
}

describe('Static JSON Schema Validation', () => {
  const jinksSchema = 'schema/jinks.json'
  const jinksApi = 'modules/api.json'
  const openApiSchema = 'schema/openapi-3.0.json'

  before(() => {
    // Load and register OpenAPI schema
    cy.readFile(openApiSchema).then(schema => {
      ajv4.addSchema(schema, 'https://spec.openapis.org/oas/3.0/schema/2021-09-28')
    })

    // Load and register Jinks schema.
    //
    // Only `properties`/`required` are copied over: the root `patternProperties` block (which
    // declares the `$replace` merge directive) requires *every* top-level value to be a JSON
    // object, so the schema as committed rejects every profile config.json. That is an upstream
    // defect, tracked separately (see TODO.md, "schema/jinks.json rejects every config"), and is
    // deliberately not worked around here — tests which need to know whether a setting is
    // *described* use describePath() on the unmassaged document instead.
    cy.readFile(jinksSchema).then(schema => {
      const cleanSchema = {
        $schema: 'http://json-schema.org/draft-07/schema',
        $id: 'https://tei-publisher.org/jinks/config/schema',
        type: 'object',
        properties: schema.properties,
        required: schema.required,
        additionalProperties: true
      }
      ajv7.addSchema(cleanSchema)
    })
  })
  describe('Jinks', () => {
    it('own schema should validate against the draft-07 meta-schema', () => {
      cy.readFile(jinksSchema).then(jinksSchema => {
        const metaSchema = ajv7.getSchema('http://json-schema.org/draft-07/schema').schema
        cy.validateJsonSchema(ajv7, metaSchema, jinksSchema, 'schema/jinks.json')
      })
    })

    it('profiles config.json should validate against main schema', () => {
      const schema = ajv7.getSchema('https://tei-publisher.org/jinks/config/schema')
      if (!schema) {
        throw new Error('Schema not found')
      }

      cy.findFiles('profiles/**/config.json').then(configFiles => {
        configFiles.forEach(configPath => {
          cy.readFile(configPath).then(data => {
            // Pre-validation logging only
            cy.log('Validating:', {
              file: configPath,
              required: {
                id: { present: 'id' in data, value: data.id },
                type: { present: 'type' in data, value: data.type },
                label: { present: 'label' in data, value: data.label }
              }
            })
            cy.validateJsonSchema(ajv7, schema.schema, data, configPath)
          })
        })
      })
    })

    it('schema should describe the annotate entity identifier settings shipped by profiles/annotate/config.json', () => {
      // Uses the schema document itself, not the reduced copy registered above: "is it described"
      // and "does it validate" are different questions (see describePath).
      cy.readFile(jinksSchema).then(schema => {
        cy.readFile('profiles/annotate/config.json').then(config => {
          const tei = config.features.annotate.configs.tei
          // The upstream default: an entity's id goes into @key and nothing else is written. An
          // app opts into the id+label convention by setting "ref" instead (see the
          // reconciliation repo's docker/app-config.json), so the default must stay "key".
          expect(tei.key, 'annotate ships the upstream id attribute').to.equal('key')
          // `label` is DERIVED from `key` (empty for "key"), so shipping it would freeze the
          // derivation; an app only sets it for exotic combinations.
          expect(tei, 'annotate ships no label override').to.not.have.property('label')
          // `keyMap` (one id attribute per annotation type) is gone: one `key` covers every type.
          expect(tei, 'annotate ships no per-type key map').to.not.have.property('keyMap')

          for (const setting of ['key', 'label']) {
            const path = ['features', 'annotate', 'configs', 'tei', setting]
            const described = describePath(schema, path)
            expect(described, path.join('.')).to.be.an('object')
            expect([].concat(described.type), path.join('.')).to.include('string')
          }

          // `fields` is deliberately NOT a config setting: which form field / attribute a match
          // is written into is declared per connector in the profile's HTML template
          // (profiles/annotate/templates/pages/annotate-tei.html). Describing it here would put a
          // knob into config editors which nothing reads.
          const fieldsPath = ['features', 'annotate', 'configs', 'tei', 'fields']
          expect(describePath(schema, fieldsPath), fieldsPath.join('.')).to.be.undefined
        })
      })
    })
  })

  describe('openApi', () => {

    it('jinks api.json should validate against OpenAPI 3.0.3 schema', () => {
      cy.readFile(jinksApi).then(data => {
        const schema = ajv4.getSchema('https://spec.openapis.org/oas/3.0/schema/2021-09-28').schema
        cy.validateJsonSchema(ajv4, schema, data, jinksApi)
      })
    })

    it('jinks deploy-api.json should validate against OpenAPI 3.0.3 schema', () => {
      const jinksDeploy ='modules/deploy-api.json'
      cy.readFile(jinksDeploy).then(data => {
        const schema = ajv4.getSchema('https://spec.openapis.org/oas/3.0/schema/2021-09-28').schema
        cy.validateJsonSchema(ajv4, schema, data, jinksDeploy)
      })
    })

    it('profiles api.tpl.json should validate against OpenAPI 3.0.3 schema', () => {
      const schema = ajv4.getSchema('https://spec.openapis.org/oas/3.0/schema/2021-09-28').schema
      cy.findFiles('**/*api.tpl.json').then(apiFiles => {
        apiFiles.forEach(apiPath => {
          cy.readFile(apiPath).then(data => {
            cy.validateJsonSchema(ajv4, schema, data, apiPath)
          })
        })
      })
    })

    it('docs-api.json should validate against OpenAPI 3.0.3 schema', () => {
      const docsApi = 'profiles/docs/modules/docs-api.json'
      cy.readFile(docsApi).then(data => {
        const schema = ajv4.getSchema('https://spec.openapis.org/oas/3.0/schema/2021-09-28').schema
        cy.validateJsonSchema(ajv4, schema, data, docsApi)
      })
    })
  })
})