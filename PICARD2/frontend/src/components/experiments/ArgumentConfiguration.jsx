import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { argumentError, defaultArguments } from '../../lib/argumentDefinitions'
import { buildVariationPlan, initialConfiguration, MAX_EXPERIMENTS } from '../../lib/parameterVariations'
import ParameterField from './ParameterField'
import './argumentConfiguration.css'

// `variation` is null for a single experiment, or the per-parameter
// configuration when several values were chosen. onApply(args, variation)
// returns both: `args` always holds one value per parameter.
export default function ArgumentConfiguration({ algorithmName, definitions, args, variation, onApply, onCancel }) {
  const dialogRef = useRef(null)
  const titleId = useId()
  // Keep one string per field. Joining and splitting on spaces would corrupt
  // text arguments such as a model name containing more than one word.
  const [values, setValues] = useState(() => [...args])
  const [varying, setVarying] = useState(Boolean(variation))
  const [configuration, setConfiguration] = useState(() => variation ?? initialConfiguration(definitions, args))
  const [error, setError] = useState('')
  const plan = useMemo(() => varying ? buildVariationPlan(definitions, configuration) : null, [varying, definitions, configuration])

  useEffect(() => {
    const dialog = dialogRef.current
    const previousFocus = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      previousFocus?.focus()
    }
  }, [])

  function toggleVarying(event) {
    const enabled = event.target.checked
    // Carry the single values across, so switching back and forth loses nothing.
    if (enabled) {
      setConfiguration((current) => Object.fromEntries(definitions.map((parameter, index) => [
        parameter.name, { ...current[parameter.name], value: values[index] ?? '' },
      ])))
    } else {
      setValues(definitions.map((parameter) => configuration[parameter.name].value))
    }
    setVarying(enabled)
    setError('')
  }

  function updateParameter(name, patch) {
    setConfiguration((current) => ({ ...current, [name]: { ...current[name], ...patch } }))
    setError('')
  }

  function resetDefaults() {
    if (varying) setConfiguration(initialConfiguration(definitions))
    else setValues(defaultArguments(definitions))
    setError('')
  }

  function apply(event) {
    event.preventDefault()
    if (varying) {
      setError(plan.error)
      if (!plan.error) onApply(definitions.map((parameter) => configuration[parameter.name].value), configuration)
      return
    }
    const message = argumentError(definitions, values)
    setError(message)
    if (!message) onApply(values, null)
  }

  return (
    <dialog ref={dialogRef} className={`argument-dialog panel-card${varying ? ' is-varying' : ''}`} aria-labelledby={titleId} onCancel={onCancel}>
      <p className="lcars-eyebrow">Experiment configuration</p>
      <h2 id={titleId}>{algorithmName} arguments</h2>
      <p className="helper-text">Choose a value for each argument. Available defaults are filled in to get you started.</p>
      <div className="variation-option">
        <label className="variation-toggle">
          <input type="checkbox" checked={varying} aria-describedby={`${titleId}-vary-help`} onChange={toggleVarying} />
          <span>Try several values</span>
        </label>
        <p className="helper-text" id={`${titleId}-vary-help`}>
          Choose “Vary” on any argument to give it more than one value. One experiment is created for every combination, up to {MAX_EXPERIMENTS}.
        </p>
      </div>
      {error ? <p className="message-banner message-banner-error" role="alert">{error}</p> : null}
      <form className="lcars-form" onSubmit={apply}>
        {varying ? (
          <>
            <div className="variation-parameter-grid">
              {definitions.map((parameter) => (
                <ParameterField
                  key={parameter.name}
                  parameter={parameter}
                  configuration={configuration[parameter.name]}
                  error={plan.errors[parameter.name]}
                  onChange={(patch) => updateParameter(parameter.name, patch)}
                />
              ))}
            </div>
            <p className="variation-count" role="status">
              {plan.varied.length && !Object.keys(plan.errors).length
                ? <>{plan.varied.map((axis) => `${axis.values.length} (${axis.name})`).join(' × ')} = <strong>{plan.count.toLocaleString()} {plan.count === 1 ? 'experiment' : 'experiments'}</strong></>
                : 'Choose “Vary” on at least one argument.'}
            </p>
          </>
        ) : (
          <div className="form-grid two-columns">
            {definitions.map((parameter, index) => {
              const helpId = `${titleId}-${parameter.name}`
              function changeValue(event) {
                setValues(values.map((value, position) => position === index ? event.target.value : value))
                setError('')
              }
              return (
                <label className="field" key={parameter.name}>
                  <span>{parameter.label || parameter.name}</span>
                  {parameter.type === 'choice' ? (
                    <select value={values[index]} required aria-describedby={helpId} onChange={changeValue}>
                      <option value="" disabled>Choose a value</option>
                      {parameter.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
                    </select>
                  ) : (
                    <input
                      type={parameter.type === 'string' ? 'text' : 'number'}
                      required
                      min={parameter.min ?? parameter.exclusiveMin}
                      max={parameter.max ?? parameter.exclusiveMax}
                      step={parameter.type === 'integer' ? 1 : 'any'}
                      value={values[index]}
                      aria-describedby={helpId}
                      onChange={changeValue}
                    />
                  )}
                  <small className="helper-text" id={helpId}>
                    {parameter.type}
                    {parameter.default !== undefined ? <> · Default: {String(parameter.default)}</> : null}
                    {parameter.choices ? <> · Choices: {parameter.choices.join(', ')}</> : null}
                    {parameter.min !== undefined ? <> · Minimum: {parameter.min}</> : null}
                    {parameter.max !== undefined ? <> · Maximum: {parameter.max}</> : null}
                    {parameter.exclusiveMin !== undefined ? <> · Greater than {parameter.exclusiveMin}</> : null}
                    {parameter.exclusiveMax !== undefined ? <> · Less than {parameter.exclusiveMax}</> : null}
                    {parameter.description ? <><br />{parameter.description}</> : null}
                  </small>
                </label>
              )
            })}
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="action-button secondary" onClick={resetDefaults}>Reset defaults</button>
          <button type="button" className="action-button secondary" onClick={onCancel}>Cancel</button>
          <button type="submit" className="action-button">Apply</button>
        </div>
      </form>
    </dialog>
  )
}
