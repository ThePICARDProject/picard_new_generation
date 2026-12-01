import { parseShellArguments } from './resultMetrics.js'

export function successfulComparisonExperiments(experiments, batchId = null) {
  return experiments.filter((experiment) => (
    experiment.status === 'Success'
    && (!batchId || experiment.batch_id === batchId)
  ))
}

export function getConfiguredValues(experiment, scripts) {
  const script = scripts.find((item) => item.id === experiment.script_id)
  if (experiment.batch_id) {
    const values = experiment.param_values && typeof experiment.param_values === 'object'
      ? experiment.param_values
      : {}
    if (!Object.keys(values).length) return { 'Sweep parameters': 'No structured values recorded' }
    const ordered = {}
    for (const parameter of script?.algorithm_config?.parameters ?? []) {
      if (Object.prototype.hasOwnProperty.call(values, parameter.name)) ordered[parameter.name] = values[parameter.name]
    }
    for (const name of Object.keys(values).sort()) {
      if (!Object.prototype.hasOwnProperty.call(ordered, name)) ordered[name] = values[name]
    }
    return ordered
  }

  const definitions = script?.algorithm_config?.parameters
  const argumentsList = parseShellArguments(experiment.args)
  if (definitions?.length && argumentsList?.length === definitions.length) {
    return Object.fromEntries(definitions.map((parameter, index) => [parameter.name, argumentsList[index]]))
  }

  return { 'Raw arguments': experiment.args || 'No arguments recorded' }
}

export function getConfigurationRows(experiments, scripts) {
  const rows = new Map()
  for (const experiment of experiments) {
    const values = getConfiguredValues(experiment, scripts)
    const script = scripts.find((item) => item.id === experiment.script_id)
    const definitions = script?.algorithm_config?.parameters ?? []
    const byName = new Map(definitions.map((parameter) => [parameter.name, parameter]))
    for (const name of Object.keys(values)) {
      if (!rows.has(name)) {
        const definition = byName.get(name)
        const label = definition?.label && definition.label !== name
          ? `${definition.label} (${name})`
          : name
        rows.set(name, { name, label })
      }
    }
  }
  return [...rows.values()]
}
