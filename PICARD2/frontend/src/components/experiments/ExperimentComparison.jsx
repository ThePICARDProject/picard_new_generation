import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import StatusBadge from '../common/StatusBadge'
import { apiRequest, buildApiUrl } from '../../lib/api'
import { getConfigurationRows, getConfiguredValues, successfulComparisonExperiments } from '../../lib/comparisonModel'
import { parseResultMetrics } from '../../lib/resultMetrics'

const EXECUTION_ROWS = [
  ['splittingTime', 'Splitting time'],
  ['trainingTime', 'Training time'],
  ['testingTime', 'Testing time'],
]

const CLASSIFICATION_ROWS = [
  ['accuracy', 'Accuracy'],
  ['weightedPrecision', 'Weighted precision'],
  ['weightedRecall', 'Weighted recall'],
  ['weightedF1Score', 'Weighted F1 score'],
  ['weightedFalsePositiveRate', 'Weighted false positive rate'],
]

const CLASS_ROWS = [
  ['precision', 'Precision'],
  ['recall', 'Recall'],
  ['f1Score', 'F1 score'],
  ['falsePositiveRate', 'False positive rate'],
]

function formatTime(value) {
  if (!Number.isFinite(value)) return 'N/A'
  const places = Math.abs(value) < 0.1 ? 9 : 3
  return `${value.toFixed(places).replace(/0+$/, '').replace(/\.$/, '')} s`
}

function formatRatio(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(4)}%` : 'N/A'
}

function normalizeValue(value) {
  if (value === null || value === undefined || value === '') return 'N/A'
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function valuesDiffer(values) {
  return new Set(values.map(normalizeValue)).size > 1
}

function experimentLabel(experiment) {
  const shortId = String(experiment.id).slice(0, 8)
  const sweep = experiment.batch_name && Number.isInteger(experiment.sweep_index)
    ? `${experiment.batch_name} · Run ${experiment.sweep_index + 1}`
    : 'Standalone run'
  return `${experiment.script_name} ${experiment.dataset_name || 'No dataset'} ${sweep} ${shortId}`.toLowerCase()
}

function identity(experiment) {
  return {
    name: experiment.script_name,
    dataset: experiment.dataset_name || 'No dataset',
    id: String(experiment.id),
    sweep: experiment.batch_name && Number.isInteger(experiment.sweep_index)
      ? `${experiment.batch_name} · Run ${experiment.sweep_index + 1}`
      : 'Standalone',
    created: new Date(experiment.created_at).toLocaleString(),
  }
}

export default function ExperimentComparison({
  experiments,
  scripts,
  selectedIds,
  onSelectionChange,
}) {
  const [searchValue, setSearchValue] = useState('')
  const deferredSearchValue = useDeferredValue(searchValue)
  const resultCache = useRef(new Map())
  const [, setResultVersion] = useState(0)

  const candidates = useMemo(
    () => successfulComparisonExperiments(experiments),
    [experiments],
  )
  const filteredCandidates = useMemo(() => {
    const query = deferredSearchValue.trim().toLowerCase()
    return candidates.filter((experiment) => experimentLabel(experiment).includes(query))
  }, [candidates, deferredSearchValue])
  const selectedExperiments = useMemo(
    () => candidates.filter((experiment) => selectedIds.includes(experiment.id)),
    [candidates, selectedIds],
  )
  const selectableIdSignature = candidates.map((experiment) => experiment.id).join('|')
  const selectionSignature = selectedIds.map((id) => {
    const experiment = experiments.find((item) => item.id === id)
    return `${id}:${experiment?.status || 'missing'}:${experiment?.result_url || ''}:${Boolean(experiment?.has_result)}`
  }).join('|')

  useEffect(() => {
    if (!experiments.length) return
    const selectableIds = new Set(candidates.map((experiment) => experiment.id))
    const validSelection = selectedIds.filter((id) => selectableIds.has(id))
    if (validSelection.length !== selectedIds.length) onSelectionChange(validSelection)
  }, [candidates, experiments.length, onSelectionChange, selectableIdSignature, selectedIds])

  useEffect(() => {
    const selected = new Set(selectedExperiments.map((experiment) => experiment.id))
    for (const id of resultCache.current.keys()) {
      const experiment = experiments.find((item) => item.id === id)
      if (!selected.has(id) || !experiment || experiment.status !== 'Success') {
        resultCache.current.delete(id)
      }
    }

    for (const experiment of selectedExperiments) {
      if (!experiment.has_result || resultCache.current.has(experiment.id)) continue
      const request = { status: 'loading' }
      resultCache.current.set(experiment.id, request)
      apiRequest(experiment.result_url).then((content) => {
        if (resultCache.current.get(experiment.id) !== request) return
        resultCache.current.set(experiment.id, {
          status: 'ready',
          metrics: parseResultMetrics(content),
        })
        setResultVersion((version) => version + 1)
      }).catch((error) => {
        if (resultCache.current.get(experiment.id) !== request) return
        resultCache.current.set(experiment.id, {
          status: 'error',
          message: error instanceof Error ? error.message : 'Unable to retrieve result file.',
        })
        setResultVersion((version) => version + 1)
      })
    }
  }, [experiments, selectedExperiments, selectedIds, selectionSignature])

  const resultsById = new Map(
    selectedExperiments.map((experiment) => [experiment.id, resultCache.current.get(experiment.id)]),
  )
  const parsedMetrics = selectedExperiments
    .map((experiment) => resultsById.get(experiment.id)?.metrics)
    .filter(Boolean)
  const classLabels = [...new Set(parsedMetrics.flatMap((metrics) => Object.keys(metrics.classes)))].sort()
  const configurationById = new Map(
    selectedExperiments.map((experiment) => [experiment.id, getConfiguredValues(experiment, scripts)]),
  )
  const configurationRows = getConfigurationRows(selectedExperiments, scripts)
  const hasDifferentAlgorithms = new Set(selectedExperiments.map((experiment) => experiment.script_id)).size > 1
  const hasDifferentDatasets = new Set(selectedExperiments.map((experiment) => experiment.dataset_id)).size > 1
  const hasExecutionMetrics = parsedMetrics.some((metrics) => Object.keys(metrics.execution).length)
  const hasClassificationMetrics = parsedMetrics.some((metrics) => Object.keys(metrics.classification).length)
  const hasClassMetrics = classLabels.length > 0

  function toggleExperiment(experimentId) {
    onSelectionChange(
      selectedIds.includes(experimentId)
        ? selectedIds.filter((id) => id !== experimentId)
        : [...selectedIds, experimentId],
    )
  }

  function retryResult(experiment) {
    const request = { status: 'loading' }
    resultCache.current.set(experiment.id, request)
    setResultVersion((version) => version + 1)
    apiRequest(experiment.result_url).then((content) => {
      if (resultCache.current.get(experiment.id) !== request) return
      resultCache.current.set(experiment.id, { status: 'ready', metrics: parseResultMetrics(content) })
      setResultVersion((version) => version + 1)
    }).catch((error) => {
      if (resultCache.current.get(experiment.id) !== request) return
      resultCache.current.set(experiment.id, {
        status: 'error',
        message: error instanceof Error ? error.message : 'Unable to retrieve result file.',
      })
      setResultVersion((version) => version + 1)
    })
  }

  function metricValue(experiment, section, metric) {
    return resultsById.get(experiment.id)?.metrics?.[section]?.[metric] ?? null
  }

  function renderSection(title, className) {
    return <tr className={`comparison-section ${className}`} key={`section-${title}`}>
      <th colSpan={selectedExperiments.length + 1}>{title}</th>
    </tr>
  }

  function renderRow(label, values, formatter = normalizeValue, highlight = false) {
    const different = highlight && valuesDiffer(values)
    return <tr key={label}>
      <th scope="row">{label}</th>
      {values.map((value, index) => (
        <td className={different ? 'comparison-different' : ''} key={selectedExperiments[index].id}>
          {formatter(value)}
        </td>
      ))}
    </tr>
  }

  function renderMetricRows(section, definitions, formatter) {
    return definitions.map(([key, label]) => renderRow(
      label,
      selectedExperiments.map((experiment) => metricValue(experiment, section, key)),
      formatter,
    ))
  }

  return (
    <section className="panel-grid list-detail-layout results-layout">
      <article className="panel-card list-panel results-catalog">
        <div className="panel-heading-row results-catalog-heading">
          <div>
            <p className="lcars-eyebrow">Successful runs</p>
            <h2>Results catalog</h2>
          </div>
          <label className="field field-compact">
            <span className="sr-only">Search successful experiments</span>
            <input
              type="search"
              value={searchValue}
              onChange={(event) => setSearchValue(event.target.value)}
              placeholder="Search runs"
            />
          </label>
        </div>

        <div className="results-selection-summary">
          <span>{selectedExperiments.length} selected</span>
          {selectedIds.length ? (
            <button type="button" className="text-button" onClick={() => onSelectionChange([])}>
              Clear selection
            </button>
          ) : null}
        </div>

        {candidates.length ? (
          filteredCandidates.length ? (
            <ul className="experiment-list results-run-list">
              {filteredCandidates.map((experiment) => {
                const selected = selectedIds.includes(experiment.id)
                return (
                  <li key={experiment.id}>
                    <label className={`experiment-row results-run-row${selected ? ' selected' : ''}`}>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggleExperiment(experiment.id)}
                      />
                      <span className="results-run-identity">
                        <strong>{experiment.script_name}</strong>
                        <span>{experiment.dataset_name || 'No dataset'}</span>
                        <small>
                          {experiment.batch_name && Number.isInteger(experiment.sweep_index)
                            ? `${experiment.batch_name} · Run ${experiment.sweep_index + 1} · ${String(experiment.id).slice(0, 8)}`
                            : `Standalone · ${String(experiment.id).slice(0, 8)}`}
                        </small>
                      </span>
                      <StatusBadge status={experiment.status} />
                    </label>
                  </li>
                )
              })}
            </ul>
          ) : (
            <div className="empty-state">No successful experiments match this search.</div>
          )
        ) : (
          <div className="empty-state">No successful experiments are available yet.</div>
        )}
      </article>

      <article className="panel-card detail-panel results-viewer">
        {selectedExperiments.length === 0 ? (
          <>
            <p className="lcars-eyebrow">Results viewer</p>
            <h2>Select an experiment</h2>
            <p className="helper-text">Choose one successful run to inspect its configuration and metrics, or select several to compare them side by side.</p>
          </>
        ) : (
          <>
            <div className="detail-header">
              <div>
                <p className="lcars-eyebrow">{selectedExperiments.length === 1 ? 'Experiment results' : 'Side-by-side comparison'}</p>
                <h2>{selectedExperiments.length === 1 ? 'Run results' : `${selectedExperiments.length} selected runs`}</h2>
              </div>
              <span className="results-count-badge">{selectedExperiments.length} selected</span>
            </div>

            {hasDifferentAlgorithms || hasDifferentDatasets ? (
              <p className="helper-text results-notice">
                Selected runs use different {hasDifferentAlgorithms && hasDifferentDatasets ? 'algorithms and datasets' : hasDifferentAlgorithms ? 'algorithms' : 'datasets'} and may not be directly comparable. Randomized partitions can also vary; no ranking or statistical significance is implied.
              </p>
            ) : selectedExperiments.length > 1 ? (
              <p className="helper-text results-notice">
                Randomized training/testing partitions can vary; no ranking or statistical significance is implied.
              </p>
            ) : null}

            <div className="comparison-table-scroll" role="region" aria-label="Experiment results and comparison" tabIndex={0}>
              <table className="comparison-table results-table">
                <thead>
                  <tr>
                    <th scope="col">Details</th>
                    {selectedExperiments.map((_, index) => (
                      <th scope="col" key={selectedExperiments[index].id}>
                        {selectedExperiments.length === 1 ? 'Selected experiment' : `Experiment ${index + 1}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {renderSection('Experiment information', 'comparison-section-orange')}
                  {[
                    ['Algorithm', 'name'],
                    ['Dataset', 'dataset'],
                    ['Experiment ID', 'id'],
                    ['Sweep / run', 'sweep'],
                    ['Created', 'created'],
                  ].map(([label, key]) => renderRow(
                    label,
                    selectedExperiments.map((experiment) => identity(experiment)[key]),
                  ))}
                  <tr>
                    <th scope="row">Original result</th>
                    {selectedExperiments.map((experiment) => (
                      <td key={experiment.id}>
                        {experiment.has_result
                          ? <a href={buildApiUrl(experiment.result_url)}>Download result</a>
                          : 'N/A'}
                      </td>
                    ))}
                  </tr>

                  {renderSection('Configured algorithm parameters', 'comparison-section-lavender')}
                  {configurationRows.map(({ name, label }) => renderRow(
                    label,
                    selectedExperiments.map((experiment) => configurationById.get(experiment.id)?.[name]),
                    normalizeValue,
                    true,
                  ))}
                </tbody>
                {hasExecutionMetrics || hasClassificationMetrics || hasClassMetrics ? (
                  <tbody>
                    {hasExecutionMetrics ? (
                      <>
                        {renderSection('Execution performance', 'comparison-section-orange')}
                        {renderMetricRows('execution', EXECUTION_ROWS, formatTime)}
                      </>
                    ) : null}
                    {hasClassificationMetrics ? (
                      <>
                        {renderSection('Classification performance', 'comparison-section-lavender')}
                        {renderMetricRows('classification', CLASSIFICATION_ROWS, formatRatio)}
                      </>
                    ) : null}
                    {hasClassMetrics ? (
                      <>
                        {renderSection('Class-specific performance', 'comparison-section-orange')}
                        {classLabels.flatMap((classLabel) => CLASS_ROWS.map(([key, label]) => renderRow(
                          `${label} (${classLabel})`,
                          selectedExperiments.map((experiment) => (
                            resultsById.get(experiment.id)?.metrics?.classes?.[classLabel]?.[key] ?? null
                          )),
                          formatRatio,
                        )))}
                      </>
                    ) : null}
                  </tbody>
                ) : null}
                <tbody>
                  {renderSection('Result availability', 'comparison-section-lavender')}
                  {renderRow(
                    'Structured metrics',
                    selectedExperiments.map((experiment) => {
                      if (!experiment.has_result) return 'Result file unavailable'
                      const result = resultsById.get(experiment.id)
                      if (!result || result.status === 'loading') return 'Loading result file…'
                      if (result.status === 'error') return `Request failed: ${result.message}`
                      return result.metrics ? 'Recognized metrics available' : 'Not available for this format'
                    }),
                  )}
                </tbody>
              </table>
            </div>

            {selectedExperiments.some((experiment) => resultsById.get(experiment.id)?.status === 'error') ? (
              <div className="comparison-retries">
                {selectedExperiments.filter((experiment) => resultsById.get(experiment.id)?.status === 'error').map((experiment) => (
                  <button
                    type="button"
                    className="action-button secondary tiny"
                    key={experiment.id}
                    onClick={() => retryResult(experiment)}
                  >
                    Retry {String(experiment.id).slice(0, 8)}
                  </button>
                ))}
              </div>
            ) : null}
            <p className="helper-text results-footnote">Configured values are recorded settings; they do not prove an algorithm used a parameter.</p>
          </>
        )}
      </article>
    </section>
  )
}
