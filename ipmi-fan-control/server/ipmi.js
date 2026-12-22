import { execFile } from 'node:child_process'
import { HARD_MINIMUM_PERCENT } from './config.js'

const SENSOR_TIMEOUT = 25000
const COMMAND_TIMEOUT = 8000

function number(value) {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseSensors(stdout) {
  return stdout
    .split('\n')
    .map((line) => line.split('|').map((column) => column.trim()))
    .filter((columns) => columns.length >= 4 && columns[0])
    .map((columns) => {
      const discrete = columns[2] === 'discrete'
      return {
        name: columns[0],
        value: discrete ? null : number(columns[1]),
        raw: columns[1],
        unit: columns[2],
        status: columns[3],
        lowerCritical: number(columns[5]),
        upperWarning: number(columns[7]),
        upperCritical: number(columns[8]),
      }
    })
}

export class Ipmi {
  constructor() {
    this.queue = Promise.resolve()
    this.child = null
    this.closing = false
  }

  enqueue(task) {
    const result = this.queue.then(task)
    this.queue = result.catch(() => {})
    return result
  }

  run(args, timeout) {
    return new Promise((resolve, reject) => {
      this.child = execFile(
        'ipmitool',
        args,
        { timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } },
        (error, stdout, stderr) => {
          this.child = null
          if (!error) return resolve(stdout)
          let message = stderr
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !line.includes('unexpected ID') && !line.includes('IANA PEN'))
            .at(-1)
          if (error.code === 'ENOENT') message = 'ipmitool is not installed'
          if (error.killed) message = 'ipmitool timed out'
          const failure = new Error(message || `ipmitool exited with code ${error.code}`)
          failure.stdout = stdout
          reject(failure)
        },
      )
    })
  }

  readSensors() {
    return this.enqueue(async () => {
      if (this.closing) throw new Error('Shutting down')
      let stdout
      try {
        stdout = await this.run(['sensor'], SENSOR_TIMEOUT)
      } catch (error) {
        if (!parseSensors(error.stdout ?? '').some((sensor) => sensor.name === 'Fan 1 Tach')) throw error
        stdout = error.stdout
      }
      const sensors = parseSensors(stdout)
      if (!sensors.length) throw new Error('ipmitool returned no sensors')
      return sensors
    })
  }

  setManual(percent) {
    const safe = Math.min(100, Math.max(HARD_MINIMUM_PERCENT, Math.round(percent)))
    const hex = `0x${safe.toString(16).padStart(2, '0')}`
    return this.run(['raw', '0x3a', '0x07', '0x01', hex, '0x01'], COMMAND_TIMEOUT)
  }

  setAuto() {
    return this.run(['raw', '0x3a', '0x07', '0x01', '0x00', '0x00'], COMMAND_TIMEOUT)
  }

  async shutdown() {
    this.closing = true
    this.child?.kill('SIGKILL')
    await this.queue
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await this.setAuto()
        return true
      } catch (error) {
        console.error(`Could not restore BMC control (attempt ${attempt}): ${error.message}`)
      }
    }
    return false
  }
}
