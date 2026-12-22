import { curveSpeed, followTemperature } from './curve.js'

export const CPU_CURVE = [
  { temp: 38, speed: 15 },
  { temp: 48, speed: 22 },
  { temp: 58, speed: 35 },
  { temp: 66, speed: 55 },
  { temp: 72, speed: 80 },
  { temp: 77, speed: 100 },
]
const AMBIENT_CURVE = [
  { temp: 26, speed: 15 },
  { temp: 31, speed: 25 },
  { temp: 36, speed: 50 },
  { temp: 41, speed: 100 },
]
const TREND_WINDOW = 60000
const LOOK_AHEAD_SECONDS = 20
const LOOK_AHEAD_LIMIT = 8
const SLOWDOWN_PER_SECOND = 0.3

export class SmartAuto {
  constructor() {
    this.reset()
  }

  reset() {
    this.samples = []
    this.cpuTemperature = null
    this.ambientTemperature = null
    this.exact = null
    this.percent = null
    this.driver = null
    this.updatedAt = null
  }

  expectedCpu(cpu, now) {
    this.samples = this.samples.filter((sample) => now - sample.time <= TREND_WINDOW)
    this.samples.push({ time: now, cpu })
    const first = this.samples[0]
    const seconds = (now - first.time) / 1000
    if (seconds < 10) return cpu
    const rise = ((cpu - first.cpu) / seconds) * LOOK_AHEAD_SECONDS
    return cpu + Math.min(LOOK_AHEAD_LIMIT, Math.max(0, rise))
  }

  update(cpu, ambient, hysteresis, now = Date.now()) {
    this.cpuTemperature = followTemperature(this.cpuTemperature, this.expectedCpu(cpu, now), hysteresis)
    if (ambient !== null) this.ambientTemperature = followTemperature(this.ambientTemperature, ambient, 1)
    const cpuDemand = curveSpeed(CPU_CURVE, this.cpuTemperature)
    const ambientDemand = this.ambientTemperature === null ? 0 : curveSpeed(AMBIENT_CURVE, this.ambientTemperature)
    const demand = Math.max(cpuDemand, ambientDemand)
    const elapsed = this.updatedAt === null ? 0 : (now - this.updatedAt) / 1000
    this.exact = this.exact === null ? demand : Math.max(demand, this.exact - elapsed * SLOWDOWN_PER_SECOND)
    this.percent = Math.round(this.exact)
    this.driver = ambientDemand > cpuDemand ? 'ambient' : 'cpu'
    this.updatedAt = now
  }
}
