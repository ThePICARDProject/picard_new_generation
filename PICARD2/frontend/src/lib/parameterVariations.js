import { argumentError, defaultArguments } from './argumentDefinitions.js'

// Choosing several values for an algorithm's parameters creates one ordinary
// experiment per combination. This module holds the form state for that
// option in the "Configure arguments" dialog.

// Matches the backend default (MAX_EXPERIMENTS_PER_REQUEST). The server's
// limit is authoritative; this only gives early feedback in the form.
export const MAX_EXPERIMENTS = 100

// One entry per parameter. `value` is the single value used when the
// parameter is not varied; the other fields hold the candidate values.
export function initialConfiguration(definitions, args = []) {
  const defaults = defaultArguments(definitions)
  return Object.fromEntries(definitions.map((parameter, index) => {
    const value = args[index] ?? defaults[index] ?? ''
    return [parameter.name, {
      vary: false, value, mode: 'values',
      candidates: value, selected: value ? [value] : [],
      start: value, end: '', step: '1',
    }]
  }))
}

function validateValue(parameter, value) {
  const error = argumentError([parameter], [value])
  if (error) throw new Error(error)
  if (parameter.type === 'choice' && !parameter.choices.includes(value)) {
    throw new Error(`Choose a valid value for ${parameter.label || parameter.name}.`)
  }
  if (parameter.type === 'integer' && !Number.isSafeInteger(Number(value))) {
    throw new Error(`${parameter.name} must be a safe integer.`)
  }
  if (!['integer', 'number', 'choice', 'string'].includes(parameter.type)) {
    throw new Error(`Unsupported parameter type: ${parameter.type}.`)
  }
  return ['integer', 'number'].includes(parameter.type) ? Number(value) : value
}

export function candidateValues(parameter, configuration) {
  let values
  if (!configuration.vary) {
    values = [configuration.value]
  } else if (configuration.mode === 'range' && ['integer', 'number'].includes(parameter.type)) {
    const { start, end, step } = configuration
    if ([start, end, step].some((value) => !String(value).trim())) throw new Error('Enter a start, end, and step.')
    const first = Number(start), last = Number(end), increment = Number(step)
    if (![first, last, increment].every(Number.isFinite) || increment <= 0 || last < first) {
      throw new Error('Use finite numbers, an end ≥ start, and a positive step.')
    }
    if (parameter.type === 'integer' && ![first, last, increment].every(Number.isSafeInteger)) {
      throw new Error('Integer ranges require whole-number start, end, and step values.')
    }
    validateValue(parameter, String(first))
    validateValue(parameter, String(last))
    const count = Math.floor((last - first) / increment + 1e-9) + 1
    if (count > MAX_EXPERIMENTS) throw new Error(`A range can contain at most ${MAX_EXPERIMENTS} values.`)
    values = Array.from({ length: count }, (_, index) => String(Number((first + index * increment).toPrecision(15))))
    if (values.length > 1 && new Set(values).size !== values.length) throw new Error('This step is too small for the selected range.')
  } else if (parameter.type === 'choice') {
    values = configuration.selected
  } else {
    // Newlines support multi-word string arguments; commas are also accepted.
    values = configuration.candidates.split(/[,\n]/).map((value) => value.trim())
  }
  if (!values?.length || values.some((value) => !String(value).trim())) {
    throw new Error('Enter at least one non-empty candidate; remove empty separators.')
  }
  if (values.length > MAX_EXPERIMENTS) throw new Error(`Use at most ${MAX_EXPERIMENTS} candidate values.`)
  return [...new Set(values.map((value) => validateValue(parameter, String(value))))]
}

// Expand the configuration into its combinations, with per-parameter errors.
export function buildVariationPlan(definitions, configuration) {
  const errors = {}, axes = []
  for (const parameter of definitions) {
    try {
      const settings = configuration[parameter.name]
      axes.push({ name: parameter.name, varied: Boolean(settings?.vary), values: candidateValues(parameter, settings) })
    } catch (error) {
      errors[parameter.name] = error.message
    }
  }
  const varied = axes.filter((axis) => axis.varied)
  const count = axes.reduce((total, axis) => total * axis.values.length, 1)
  const error = Object.keys(errors).length ? 'Check the highlighted parameters.'
    : !varied.length ? 'Choose “Vary” for at least one parameter.'
      : count > MAX_EXPERIMENTS ? `This creates ${count.toLocaleString()} experiments. Reduce it to ${MAX_EXPERIMENTS} or fewer.` : ''
  const combinations = error ? [] : axes.reduce((rows, axis) => rows.flatMap((row) => axis.values.map((value) => ({ ...row, [axis.name]: value }))), [{}])
  return { errors, error, axes, varied, count: Object.keys(errors).length ? 0 : count, combinations }
}

// The API's `parameters` object: a fixed value, an explicit list, or an
// inclusive {start, stop, step} range for each parameter.
export function toParameterDefinition(definitions, configuration) {
  return Object.fromEntries(definitions.map((parameter) => {
    const settings = configuration[parameter.name] || {}
    if (!settings.vary) return [parameter.name, settings.value]
    if (settings.mode === 'range' && ['integer', 'number'].includes(parameter.type)) {
      return [parameter.name, { start: settings.start, stop: settings.end, step: settings.step }]
    }
    if (parameter.type === 'choice') return [parameter.name, settings.selected]
    return [parameter.name, settings.candidates.split(/[,\n]/).map((value) => value.trim()).filter(Boolean)]
  }))
}
