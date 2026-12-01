import assert from 'node:assert/strict'
import test from 'node:test'
import { getConfiguredValues, getConfigurationRows, successfulComparisonExperiments } from './comparisonModel.js'

test('sweep preselection is limited to successful experiments from that exact batch', () => {
  const experiments = [
    { id: 'sweep-success', batch_id: 'requested', status: 'Success' },
    { id: 'other-sweep', batch_id: 'different', status: 'Success' },
    { id: 'standalone', batch_id: null, status: 'Success' },
    { id: 'failed', batch_id: 'requested', status: 'Failed' },
  ]
  assert.deepEqual(
    successfulComparisonExperiments(experiments, 'requested').map((experiment) => experiment.id),
    ['sweep-success'],
  )
})

test('uses recorded structured parameter values for sweep experiments', () => {
  const values = { trees: 0, impurity: 'gini' }
  assert.deepEqual(getConfiguredValues({
    batch_id: 'sweep-id',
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
      batch_id: 'sweep',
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
