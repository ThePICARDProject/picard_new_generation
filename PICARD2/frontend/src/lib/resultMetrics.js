const NUMERIC_VALUE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

function metricValue(value) {
  if (!NUMERIC_VALUE.test(value)) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseResultMetrics(text) {
  const metrics = {
    execution: {},
    classification: {},
    classes: {},
  }
  let section = ''
  let found = false

  for (const line of String(text).split(/\r?\n/)) {
    const trimmed = line.trim()
    if (/^EXECUTION PERFORMANCE:$/i.test(trimmed)) {
      section = 'execution'
      continue
    }
    if (/^CLASSIFICATION PERFORMANCE:$/i.test(trimmed)) {
      section = 'classification'
      continue
    }
    if (/^Learned classification forest model:/i.test(trimmed)) {
      section = ''
      continue
    }

    if (section === 'execution') {
      const match = trimmed.match(new RegExp(`^(SplittingTime|TrainingTime|TestingTime)\\s*=\\s*(\\S+)\\s*$`, 'i'))
      if (match) {
        const key = `${match[1][0].toLowerCase()}${match[1].slice(1)}`
        metrics.execution[key] = metricValue(match[2])
        found = true
      }
      continue
    }

    if (section !== 'classification') {
      continue
    }

    const summaryMatch = trimmed.match(
      new RegExp(`^(Accuracy|Weighted precision|Weighted recall|Weighted F1 score|Weighted false positive rate)\\s*[:=]\\s*(\\S+)\\s*$`, 'i'),
    )
    if (summaryMatch) {
      const key = summaryMatch[1].toLowerCase().replace(/\s+([a-z])/g, (_, letter) => letter.toUpperCase())
      metrics.classification[key] = metricValue(summaryMatch[2])
      found = true
      continue
    }

    const classMatch = trimmed.match(
      new RegExp(`^(Precision|Recall|F1-Score|FPR)\\s*\\(([^()]+)\\)\\s*=\\s*(\\S+)\\s*$`, 'i'),
    )
    if (classMatch) {
      const metric = {
        precision: 'precision',
        recall: 'recall',
        'f1-score': 'f1Score',
        fpr: 'falsePositiveRate',
      }[classMatch[1].toLowerCase()]
      const label = classMatch[2].trim()
      if (label) {
        if (!Object.prototype.hasOwnProperty.call(metrics.classes, label)) {
          Object.defineProperty(metrics.classes, label, {
            value: {},
            configurable: true,
            enumerable: true,
            writable: true,
          })
        }
        metrics.classes[label][metric] = metricValue(classMatch[3])
        found = true
      }
    }
  }

  return found ? metrics : null
}

export function parseShellArguments(argumentsText) {
  const values = []
  let value = ''
  let quote = ''
  let escaped = false
  let started = false

  for (const character of String(argumentsText || '')) {
    if (escaped) {
      value += character
      escaped = false
      started = true
    } else if (character === '\\' && quote !== "'") {
      escaped = true
      started = true
    } else if (quote) {
      if (character === quote) quote = ''
      else value += character
      started = true
    } else if (character === "'" || character === '"') {
      quote = character
      started = true
    } else if (/\s/.test(character)) {
      if (started) values.push(value)
      value = ''
      started = false
    } else {
      value += character
      started = true
    }
  }

  if (escaped || quote) return null
  if (started) values.push(value)
  return values
}
