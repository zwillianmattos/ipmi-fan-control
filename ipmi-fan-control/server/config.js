import fs from 'node:fs'
import path from 'node:path'

export const HARD_MINIMUM_PERCENT = 15
export const HARD_FAILSAFE_CPU = 80
export const HARD_FAILSAFE_AMBIENT = 42
export const MODES = ['auto', 'smart', 'curve', 'manual']
export const FAILSAFE_ACTIONS = ['max', 'auto']

export const DEFAULTS = {
  mode: 'auto',
  manualPercent: 30,
  curve: [
    { temp: 35, speed: 20 },
    { temp: 50, speed: 35 },
    { temp: 65, speed: 60 },
    { temp: 75, speed: 100 },
  ],
  settings: {
    pollIntervalSeconds: 10,
    hysteresis: 3,
    minimumPercent: HARD_MINIMUM_PERCENT,
    failsafeCpu: HARD_FAILSAFE_CPU,
    failsafeAmbient: HARD_FAILSAFE_AMBIENT,
    failsafeAction: 'max',
  },
}

export class ValidationError extends Error {}

function integer(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new ValidationError(`${label} must be a whole number from ${minimum} to ${maximum}`)
  }
  return value
}

export function validateMode(mode) {
  if (!MODES.includes(mode)) throw new ValidationError(`Mode must be one of: ${MODES.join(', ')}`)
  return mode
}

export function validateManual(percent, minimum = HARD_MINIMUM_PERCENT) {
  return integer(percent, Math.max(HARD_MINIMUM_PERCENT, minimum), 100, 'Fan speed')
}

export function validateCurve(curve) {
  if (!Array.isArray(curve) || curve.length < 2 || curve.length > 10) {
    throw new ValidationError('The curve needs from 2 to 10 points')
  }
  const points = curve
    .map((point) => ({
      temp: integer(point?.temp, 20, 90, 'Temperature'),
      speed: integer(point?.speed, HARD_MINIMUM_PERCENT, 100, 'Fan speed'),
    }))
    .sort((a, b) => a.temp - b.temp)
  for (let index = 1; index < points.length; index += 1) {
    if (points[index].temp === points[index - 1].temp) {
      throw new ValidationError(`Two points use ${points[index].temp} °C`)
    }
    if (points[index].speed < points[index - 1].speed) {
      throw new ValidationError('Fan speed cannot go down as temperature goes up')
    }
  }
  return points
}

export function validateSettings(settings) {
  if (!settings || typeof settings !== 'object') throw new ValidationError('Settings are missing')
  if (!FAILSAFE_ACTIONS.includes(settings.failsafeAction)) {
    throw new ValidationError(`Failsafe action must be one of: ${FAILSAFE_ACTIONS.join(', ')}`)
  }
  return {
    pollIntervalSeconds: integer(settings.pollIntervalSeconds, 5, 15, 'Control interval'),
    hysteresis: integer(settings.hysteresis, 1, 10, 'Hysteresis'),
    minimumPercent: integer(settings.minimumPercent, HARD_MINIMUM_PERCENT, 50, 'Minimum fan speed'),
    failsafeCpu: integer(settings.failsafeCpu, 60, HARD_FAILSAFE_CPU, 'CPU failsafe temperature'),
    failsafeAmbient: integer(settings.failsafeAmbient, 30, HARD_FAILSAFE_AMBIENT, 'Ambient failsafe temperature'),
    failsafeAction: settings.failsafeAction,
  }
}

function validateConfig(raw) {
  const settings = validateSettings({ ...DEFAULTS.settings, ...raw.settings })
  return {
    mode: validateMode(raw.mode ?? DEFAULTS.mode),
    manualPercent: Math.max(settings.minimumPercent, validateManual(raw.manualPercent ?? DEFAULTS.manualPercent)),
    curve: validateCurve(raw.curve ?? DEFAULTS.curve),
    settings,
  }
}

export class ConfigStore {
  constructor(directory) {
    this.file = path.join(directory, 'config.json')
    fs.mkdirSync(directory, { recursive: true })
    this.value = this.load()
  }

  load() {
    let text
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      this.write(DEFAULTS)
      return structuredClone(DEFAULTS)
    }
    try {
      return validateConfig(JSON.parse(text))
    } catch (error) {
      console.error(`Invalid config.json, using defaults: ${error.message}`)
      fs.copyFileSync(this.file, `${this.file}.invalid`)
      this.write(DEFAULTS)
      return structuredClone(DEFAULTS)
    }
  }

  write(value) {
    const temporary = `${this.file}.tmp`
    const handle = fs.openSync(temporary, 'w', 0o644)
    try {
      fs.writeFileSync(handle, `${JSON.stringify(value, null, 2)}\n`)
      fs.fsyncSync(handle)
    } finally {
      fs.closeSync(handle)
    }
    fs.renameSync(temporary, this.file)
  }

  update(changes) {
    const next = validateConfig({ ...this.value, ...changes })
    this.write(next)
    this.value = next
    return next
  }
}
