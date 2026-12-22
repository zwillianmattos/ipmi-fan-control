import { CPU_CURVE, SmartAuto } from './smart.js'
import { curveSpeed, followTemperature } from './curve.js'
import { readCpuTemperature } from './system.js'

const SENSOR_MAX_AGE = 60000
const MISSING_CPU_LIMIT = 3
const CPU_RECOVERY = 5
const AMBIENT_RECOVERY = 2
const VOLTAGES = ['Planar 3.3V', 'Planar 5V', 'Planar 12V', 'Planar VBAT']

function latch(active, value, threshold, recovery) {
  if (value === null) return active
  if (value >= threshold) return true
  return active && value > threshold - recovery
}

export class Controller {
  constructor({ config, ipmi, system, history }) {
    this.config = config
    this.ipmi = ipmi
    this.system = system
    this.history = history
    this.sensors = []
    this.sensorsAt = 0
    this.sensorError = null
    this.commandError = null
    this.cpu = { value: null, source: null, readings: [] }
    this.missingCpu = 0
    this.curveTemperature = null
    this.smart = new SmartAuto()
    this.failsafe = { cpu: false, ambient: false }
    this.applied = null
    this.lastTick = 0
    this.timer = null
    this.stopped = false
  }

  sensor(name) {
    if (Date.now() - this.sensorsAt > SENSOR_MAX_AGE) return null
    return this.sensors.find((sensor) => sensor.name === name) ?? null
  }

  ambient() {
    return this.sensor('Ambient Temp')?.value ?? null
  }

  sampleCpu() {
    this.cpu = readCpuTemperature()
    this.missingCpu = this.cpu.value === null ? this.missingCpu + 1 : 0
  }

  updateProtection() {
    const { failsafeCpu, failsafeAmbient } = this.config.value.settings
    const before = this.failsafe.cpu || this.failsafe.ambient
    this.failsafe = {
      cpu: latch(this.failsafe.cpu, this.cpu.value, failsafeCpu, CPU_RECOVERY),
      ambient: latch(this.failsafe.ambient, this.ambient(), failsafeAmbient, AMBIENT_RECOVERY),
    }
    const after = this.failsafe.cpu || this.failsafe.ambient
    if (after && !before) console.warn(`Failsafe on: CPU ${this.cpu.value} C, ambient ${this.ambient()} C`)
    if (before && !after) console.warn('Failsafe off')
  }

  controlTemperature() {
    if (this.cpu.value === null) return null
    return Math.max(this.cpu.value, this.ambient() ?? 0)
  }

  decide() {
    const { mode, manualPercent, curve, settings } = this.config.value
    if (this.failsafe.cpu || this.failsafe.ambient) {
      return settings.failsafeAction === 'max' ? { percent: 100, reason: 'failsafe' } : { percent: null, reason: 'failsafe' }
    }
    if (mode === 'auto') return { percent: null, reason: 'auto' }
    if (this.cpu.value === null) {
      if (this.applied && this.missingCpu < MISSING_CPU_LIMIT) return { percent: this.applied.percent, reason: mode }
      return { percent: null, reason: 'fallback' }
    }
    if (mode === 'manual') return { percent: Math.max(manualPercent, settings.minimumPercent), reason: 'manual' }
    if (mode === 'smart') return { percent: Math.max(this.smart.percent ?? 30, settings.minimumPercent), reason: 'smart' }
    const speed = curveSpeed(curve, this.curveTemperature ?? this.controlTemperature())
    return { percent: Math.max(speed, settings.minimumPercent), reason: 'curve' }
  }

  apply() {
    return this.ipmi.enqueue(async () => {
      if (this.stopped) return
      const decision = this.decide()
      if (decision.percent === null && this.applied?.percent === null) return
      try {
        if (decision.percent === null) await this.ipmi.setAuto()
        else await this.ipmi.setManual(decision.percent)
        this.applied = { percent: decision.percent, at: Date.now() }
        this.commandError = null
      } catch (error) {
        if (this.stopped) return
        this.applied = null
        this.commandError = error.message
        console.error(`Fan command failed: ${error.message}`)
        if (decision.reason === 'failsafe' && decision.percent !== null) {
          await this.ipmi.setAuto().catch(() => {})
        }
      }
    })
  }

  updateTargets() {
    const temperature = this.controlTemperature()
    if (this.config.value.mode !== 'smart' || temperature === null) this.smart.reset()
    else this.smart.update(this.cpu.value, this.ambient(), this.config.value.settings.hysteresis)
    if (this.config.value.mode !== 'curve' || temperature === null) {
      this.curveTemperature = null
      return
    }
    this.curveTemperature = followTemperature(this.curveTemperature, temperature, this.config.value.settings.hysteresis)
  }

  async pollSensors() {
    try {
      this.sensors = await this.ipmi.readSensors()
      this.sensorsAt = Date.now()
      this.sensorError = null
    } catch (error) {
      if (this.stopped) return
      this.sensorError = error.message
      console.error(`Sensor read failed: ${error.message}`)
    }
  }

  async tick() {
    this.sampleCpu()
    this.updateProtection()
    this.updateTargets()
    await this.apply()
    await this.pollSensors()
    this.sampleCpu()
    this.updateProtection()
    this.updateTargets()
    if (this.applied?.percent !== this.decide().percent) await this.apply()
    this.history.add({
      time: Date.now(),
      cpu: this.cpu.value,
      ambient: this.ambient(),
      rpm: this.sensor('Fan 1 Tach')?.value ?? null,
      target: this.applied?.percent ?? null,
      load: this.system.sampleLoad(),
    })
    this.lastTick = Date.now()
  }

  async loop() {
    const started = Date.now()
    try {
      await this.tick()
    } catch (error) {
      console.error('Control loop error', error)
    }
    if (this.stopped) return
    const interval = this.config.value.settings.pollIntervalSeconds * 1000
    this.timer = setTimeout(() => this.loop(), Math.max(1000, interval - (Date.now() - started)))
  }

  configure(changes) {
    this.config.update(changes)
    if (changes.curve || changes.mode) this.curveTemperature = null
    this.updateProtection()
    this.updateTargets()
    this.apply()
  }

  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    return this.ipmi.shutdown()
  }

  healthy() {
    return Date.now() - this.lastTick < 120000
  }

  status() {
    const { mode, manualPercent, curve, settings } = this.config.value
    const decision = this.decide()
    const fan = this.sensor('Fan 1 Tach')
    const ambient = this.sensor('Ambient Temp')
    return {
      time: Date.now(),
      mode,
      manualPercent,
      curve,
      settings,
      targetPercent: decision.percent,
      controlReason: decision.reason,
      controlTemperature: this.controlTemperature(),
      curveTemperature: this.curveTemperature,
      smartTemperature: this.smart.cpuTemperature,
      smartCurve: CPU_CURVE,
      smartDriver: mode === 'smart' ? this.smart.driver : null,
      appliedPercent: this.applied?.percent ?? null,
      appliedAt: this.applied?.at ?? null,
      pending: !this.applied || this.applied.percent !== decision.percent,
      failsafe: { active: this.failsafe.cpu || this.failsafe.ambient, ...this.failsafe },
      fan: { rpm: fan?.value ?? null, status: fan?.status ?? null, lowerCritical: fan?.lowerCritical ?? 480 },
      cpu: this.cpu,
      ambient: {
        value: ambient?.value ?? null,
        status: ambient?.status ?? null,
        warning: ambient?.upperWarning ?? 40,
        critical: ambient?.upperCritical ?? 50,
      },
      voltages: VOLTAGES.map((name) => ({
        name,
        value: this.sensor(name)?.value ?? null,
        status: this.sensor(name)?.status ?? null,
      })),
      bmc: {
        connected: this.sensorsAt > 0 && !this.sensorError && !this.commandError,
        starting: !this.sensorsAt && !this.sensorError,
        error: this.commandError ?? this.sensorError,
        updatedAt: this.sensorsAt || null,
      },
      sensors: Date.now() - this.sensorsAt > SENSOR_MAX_AGE ? [] : this.sensors,
      machine: this.system.snapshot(),
    }
  }
}
