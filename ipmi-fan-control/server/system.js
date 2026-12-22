import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const SYSFS = process.env.SYSFS_ROOT || '/sys'

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return null
  }
}

function list(directory) {
  try {
    return fs.readdirSync(directory)
  } catch {
    return []
  }
}

function celsius(file) {
  const text = read(file)
  if (!text) return null
  const value = Number(text) / 1000
  return Number.isFinite(value) && value > 0 && value < 130 ? Math.round(value * 10) / 10 : null
}

function coretemp() {
  const readings = []
  const root = path.join(SYSFS, 'class/hwmon')
  for (const entry of list(root)) {
    const directory = path.join(root, entry)
    if (read(path.join(directory, 'name')) !== 'coretemp') continue
    for (const file of list(directory)) {
      const match = /^temp(\d+)_input$/.exec(file)
      if (!match) continue
      const value = celsius(path.join(directory, file))
      const name = read(path.join(directory, `temp${match[1]}_label`)) ?? `Sensor ${match[1]}`
      if (value !== null) readings.push({ name, value })
    }
  }
  return readings
}

function thermalZones() {
  const root = path.join(SYSFS, 'class/thermal')
  return list(root)
    .filter((entry) => entry.startsWith('thermal_zone'))
    .map((entry) => ({
      name: read(path.join(root, entry, 'type')) ?? entry,
      value: celsius(path.join(root, entry, 'temp')),
    }))
    .filter((zone) => zone.value !== null)
}

export function readCpuTemperature() {
  const cores = coretemp()
  const zones = thermalZones()
  const packages = zones.filter((zone) => zone.name === 'x86_pkg_temp')
  const trusted = [...cores, ...packages]
  const used = trusted.length ? trusted : zones
  if (!used.length) return { value: null, source: null, readings: [] }
  return {
    value: Math.max(...used.map((reading) => reading.value)),
    source: cores.length ? 'coretemp' : packages.length ? 'x86_pkg_temp' : 'thermal_zone',
    readings: cores.length ? cores.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })) : used,
  }
}

function cpuTimes() {
  const line = read('/proc/stat')?.split('\n')[0]
  if (!line) return null
  const values = line.split(/\s+/).slice(1, 9).map(Number)
  return { idle: values[3] + values[4], total: values.reduce((sum, value) => sum + value, 0) }
}

function memory() {
  const text = read('/proc/meminfo') ?? ''
  const field = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? Number.NaN) * 1024
  const total = field('MemTotal')
  const available = field('MemAvailable')
  if (!Number.isFinite(total) || !Number.isFinite(available)) return null
  return { total, used: total - available }
}

function storage(directory) {
  try {
    const stats = fs.statfsSync(directory)
    const total = stats.blocks * stats.bsize
    return { total, used: total - stats.bfree * stats.bsize }
  } catch {
    return null
  }
}

export class SystemMonitor {
  constructor(dataDirectory) {
    this.dataDirectory = dataDirectory
    this.previous = cpuTimes()
    this.load = null
    const vendor = read(path.join(SYSFS, 'class/dmi/id/sys_vendor'))
    const product = read(path.join(SYSFS, 'class/dmi/id/product_name'))
    this.identity = {
      hostname: process.env.HOST_NAME || os.hostname(),
      model: [vendor, product].filter(Boolean).join(' ') || null,
      processor: os.cpus()[0]?.model.replace(/\s+/g, ' ').trim() || null,
      threads: os.cpus().length,
      kernel: os.release(),
    }
  }

  sampleLoad() {
    const current = cpuTimes()
    if (current && this.previous && current.total > this.previous.total) {
      const busy = 1 - (current.idle - this.previous.idle) / (current.total - this.previous.total)
      this.load = Math.round(Math.min(1, Math.max(0, busy)) * 1000) / 10
    }
    this.previous = current
    return this.load
  }

  snapshot() {
    return {
      ...this.identity,
      uptimeSeconds: Math.floor(os.uptime()),
      loadAverage: os.loadavg().map((value) => Math.round(value * 100) / 100),
      cpuLoad: this.load,
      memory: memory(),
      storage: storage(this.dataDirectory),
    }
  }
}
