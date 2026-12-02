import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildVariationPlan, candidateValues, initialConfiguration, toParameterDefinition } from './parameterVariations.js'

const manifest = JSON.parse(readFileSync(new URL('../../../backend/scripts/manifests/codrift.json', import.meta.url), 'utf8'))
const definitions = manifest.parameters
function draft() {
  const configuration = initialConfiguration(definitions)
  configuration.numTrees = { ...configuration.numTrees, vary: true, candidates: '10, 20, 30' }
  configuration.maxDepth = { ...configuration.maxDepth, vary: true, candidates: '5, 10' }
  configuration.impurity = { ...configuration.impurity, vary: true, selected: ['gini', 'entropy'] }
  return configuration
}

test('Cartesian product is 3 × 2 × 2 = 12, unique, ordered, and preserves fixed defaults', () => {
  const plan = buildVariationPlan(definitions, draft())
  assert.equal(plan.error, '')
  assert.equal(plan.count, 12)
  assert.equal(new Set(plan.combinations.map((row) => JSON.stringify(row))).size, 12)
  assert.deepEqual(plan.varied.map((axis) => axis.values.length), [3, 2, 2])
  assert.deepEqual(plan.combinations[0], { numClasses: 2, numTrees: 10, impurity: 'gini', maxDepth: 5, maxBins: 32, percentLabeled: 70, k: 1 })
  assert.equal(plan.combinations[11].numTrees, 30)
  assert.equal(plan.combinations[11].impurity, 'entropy')
  assert.equal(plan.combinations[11].maxDepth, 10)
})

test('the configuration starts from the values already chosen in the form', () => {
  const args = ['3', '50', 'entropy', '8', '16', '60', '2']
  const configuration = initialConfiguration(definitions, args)
  assert.deepEqual(definitions.map((parameter) => configuration[parameter.name].value), args)
  assert.equal(configuration.numTrees.candidates, '50')
  assert.deepEqual(configuration.impurity.selected, ['entropy'])
  assert.equal(Object.values(configuration).some((settings) => settings.vary), false)
})

test('at least one parameter must be varied', () => {
  const plan = buildVariationPlan(definitions, initialConfiguration(definitions))
  assert.match(plan.error, /at least one parameter/)
  assert.equal(plan.combinations.length, 0)
})

test('fixed values are validated alongside varied ones', () => {
  const configuration = draft()
  configuration.maxBins.value = '0'
  assert.ok(buildVariationPlan(definitions, configuration).errors.maxBins)
})

test('numeric ranges include reachable endpoints without floating point noise', () => {
  const parameter = { name: 'fraction', type: 'number', min: 0, max: 1 }
  assert.deepEqual(candidateValues(parameter, { vary: true, mode: 'range', start: '0.1', end: '0.3', step: '0.1' }), [0.1, 0.2, 0.3])
  assert.deepEqual(candidateValues(parameter, { vary: true, mode: 'range', start: '0', end: '0.5', step: '0.2' }), [0, 0.2, 0.4])
  for (const patch of [{ step: '0' }, { step: '-1' }, { start: '' }, { end: '-1' }, { end: 'Infinity' }, { end: '2' }, { step: '0.00001' }]) {
    assert.throws(() => candidateValues(parameter, { vary: true, mode: 'range', start: '0', end: '1', step: '0.1', ...patch }))
  }
  assert.throws(() => candidateValues({ name: 'trees', type: 'integer' }, { vary: true, mode: 'range', start: '1', end: '3', step: '.5' }))
})

test('validation rejects empty selections, invalid choices, numeric bounds, and excessive products', () => {
  const values = draft()
  values.impurity.selected = []
  assert.ok(buildVariationPlan(definitions, values).errors.impurity)
  values.impurity.selected = ['bogus']
  assert.ok(buildVariationPlan(definitions, values).errors.impurity)
  values.impurity.selected = ['gini', 'entropy']
  values.numTrees.candidates = '10, '
  assert.ok(buildVariationPlan(definitions, values).errors.numTrees)
  values.numTrees.candidates = '1.5'
  assert.ok(buildVariationPlan(definitions, values).errors.numTrees)
  values.numTrees.candidates = 'NaN'
  assert.ok(buildVariationPlan(definitions, values).errors.numTrees)
  values.numTrees.candidates = '0'
  assert.ok(buildVariationPlan(definitions, values).errors.numTrees)
  values.numTrees = { ...values.numTrees, mode: 'range', start: '1', end: '100', step: '1' }
  const plan = buildVariationPlan(definitions, values)
  assert.equal(plan.count, 400)
  assert.match(plan.error, /100 or fewer/)
  assert.equal(plan.combinations.length, 0)
})

test('unfamiliar string parameters preserve spaces and numeric duplicates count once', () => {
  const fields = [{ name: 'modelName', type: 'string', default: 'My first model' }, { name: 'rate', type: 'number', default: 0.1 }]
  const configuration = initialConfiguration(fields)
  configuration.modelName = { ...configuration.modelName, vary: true, candidates: 'My first model\nAnother model' }
  configuration.rate = { ...configuration.rate, vary: true, candidates: '0.1, 0.10, 0.2' }
  const plan = buildVariationPlan(fields, configuration)
  assert.equal(plan.count, 4)
  assert.equal(plan.combinations[0].modelName, 'My first model')
  assert.deepEqual(plan.axes[1].values, [0.1, 0.2])
})

test('form state becomes the API parameters: fixed values, lists, choices and ranges', () => {
  const configuration = draft()
  configuration.maxBins = { ...configuration.maxBins, vary: true, mode: 'range', start: '16', end: '64', step: '16' }
  const parameters = toParameterDefinition(definitions, configuration)
  assert.deepEqual(parameters.numTrees, ['10', '20', '30'])
  assert.deepEqual(parameters.impurity, ['gini', 'entropy'])
  assert.deepEqual(parameters.maxBins, { start: '16', stop: '64', step: '16' })
  assert.equal(parameters.numClasses, '2')
})
