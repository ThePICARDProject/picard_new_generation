import assert from 'node:assert/strict'
import test from 'node:test'
import { parseResultMetrics, parseShellArguments } from './resultMetrics.js'

test('parses CoDRIFt execution, weighted, and dynamically labelled class metrics', () => {
  const result = `EXECUTION PERFORMANCE:
SplittingTime=4.459014941
TrainingTime=55.278116326
TestingTime=0.007279563

CLASSIFICATION PERFORMANCE:
Confusion matrix (predicted classes are in columns):
29973.0  250.0
27.0     1040.0

Summary Statistics:
Accuracy = 0.9911473314157878
Precision(0.0) = 0.9991
Precision(1.0) = 0.8062015503875969
Recall(0.0) = 0.9917281540548589
Recall(1.0) = 0.9746954076850984
FPR(0.0) = 0.02530459231490159
FPR(1.0) = 0.008271845945141118
F1-Score(0.0) = 0.9954004284077512
F1-Score(1.0) = 0.8824777259227833
Weighted precision: 0.992522095054764
Weighted recall: 0.9911473314157877
Weighted F1 score: 0.9915497245550359
Weighted false positive rate: 0.024723769675830502

Learned classification forest model:
TREE 1: SOURCE=labeled LABEL=1.0 RECALL=0.9404466501240695
DecisionTreeModel classifier of depth 6 with 47 nodes`

  assert.deepEqual(parseResultMetrics(result), {
    execution: {
      splittingTime: 4.459014941,
      trainingTime: 55.278116326,
      testingTime: 0.007279563,
    },
    classification: {
      accuracy: 0.9911473314157878,
      weightedPrecision: 0.992522095054764,
      weightedRecall: 0.9911473314157877,
      weightedF1Score: 0.9915497245550359,
      weightedFalsePositiveRate: 0.024723769675830502,
    },
    classes: {
      '0.0': {
        precision: 0.9991,
        recall: 0.9917281540548589,
        falsePositiveRate: 0.02530459231490159,
        f1Score: 0.9954004284077512,
      },
      '1.0': {
        precision: 0.8062015503875969,
        recall: 0.9746954076850984,
        falsePositiveRate: 0.008271845945141118,
        f1Score: 0.8824777259227833,
      },
    },
  })
})

test('preserves zero and marks malformed or non-finite recognized values unavailable', () => {
  const parsed = parseResultMetrics(`EXECUTION PERFORMANCE:
TrainingTime=0
TestingTime=Infinity
CLASSIFICATION PERFORMANCE:
Accuracy = malformed
Weighted precision: 0x10
Weighted recall: 0`)

  assert.equal(parsed.execution.trainingTime, 0)
  assert.equal(parsed.execution.testingTime, null)
  assert.equal(parsed.classification.accuracy, null)
  assert.equal(parsed.classification.weightedPrecision, null)
  assert.equal(parsed.classification.weightedRecall, 0)
})

test('does not parse confusion matrix numbers or learned tree descriptions as metrics', () => {
  assert.equal(parseResultMetrics(`CLASSIFICATION PERFORMANCE:
1.0 2.0
Learned classification forest model:
Accuracy = 0.99`), null)
})

test('keeps dynamic labels such as constructor and __proto__ as ordinary data keys', () => {
  const parsed = parseResultMetrics(`CLASSIFICATION PERFORMANCE:
Precision(constructor) = 0.5
Recall(__proto__) = 0`)

  assert.equal(parsed.classes.constructor.precision, 0.5)
  assert.equal(parsed.classes.__proto__.recall, 0)
  assert.equal(Object.getPrototypeOf(parsed.classes), Object.prototype)
})

test('parses positional arguments using shell quoting and rejects malformed quotes', () => {
  assert.deepEqual(parseShellArguments(`2 10 gini 'model with spaces' "quoted value"`), [
    '2',
    '10',
    'gini',
    'model with spaces',
    'quoted value',
  ])
  assert.deepEqual(parseShellArguments(`'it'"'"'s valid'`), ["it's valid"])
  assert.equal(parseShellArguments("'unfinished"), null)
})
