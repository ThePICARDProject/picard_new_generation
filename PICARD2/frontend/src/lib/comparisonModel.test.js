import assert from 'node:assert/strict'
import test from 'node:test'
import { getConfiguredValues, getConfigurationRows, successfulComparisonExperiments } from './comparisonModel.js'

test('only successful experiments can be compared', () => {
  const experiments = [
    { id: 'success', status: 'Success' },
    { id: 'failed', status: 'Failed' },
    { id: 'running', status: 'Running' },
  ]
  assert.deepEqual(
    successfulComparisonExperiments(experiments).map((experiment) => experiment.id),
    ['success'],
  )
})

test('uses recorded parameter values when an experiment has them', () => {
  const values = { trees: 0, impurity: 'gini' }
  assert.deepEqual(getConfiguredValues({
    args: '0 gini',
    param_values: values,
  }, []), values)
})

test('aligns standalone arguments to the associated script manifest in order', () => {
  const experiment = {
    script_id: 'script-id',
    args: `10 'model name'`,
  }
  const scripts = [{
    id: 'script-id',
    algorithm_config: {
      parameters: [{ name: 'trees' }, { name: 'model' }],
    },
  }]

  assert.deepEqual(getConfiguredValues(experiment, scripts), {
    trees: '10',
    model: 'model name',
  })

  test('orders parameters by manifest definition and uses its display labels', () => {
    const experiment = {
      script_id: 'codrift',
      param_values: { k: 1, numTrees: 10, numClasses: 2, impurity: 'gini' },
    }
    const scripts = [{
      id: 'codrift',
      algorithm_config: {
        parameters: [
          { name: 'numClasses', label: 'Number of classes' },
          { name: 'numTrees', label: 'Number of trees' },
          { name: 'impurity', label: 'Impurity measure' },
        ],
      },
    }]

    assert.deepEqual(Object.keys(getConfiguredValues(experiment, scripts)), [
      'numClasses', 'numTrees', 'impurity', 'k',
    ])
    assert.deepEqual(getConfigurationRows([experiment], scripts), [
      { name: 'numClasses', label: 'Number of classes (numClasses)' },
      { name: 'numTrees', label: 'Number of trees (numTrees)' },
      { name: 'impurity', label: 'Impurity measure (impurity)' },
      { name: 'k', label: 'k' },
    ])
  })
})

test('falls back to the original arguments when manifest mapping is unavailable', () => {
  assert.deepEqual(getConfiguredValues({
    script_id: 'script-id',
    args: '10 gini',
  }, [{
    id: 'script-id',
    algorithm_config: { parameters: [{ name: 'trees' }] },
  }]), { 'Raw arguments': '10 gini' })
})
