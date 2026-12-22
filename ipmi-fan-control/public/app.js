import { CurvePlot, LineChart, clock, node, speedAt } from './plot.js'

const POLL_INTERVAL = 3000
const HISTORY_INTERVAL = 10000
const FAN_MAXIMUM = 5200
const MODE_NAMES = { auto: 'BMC Auto', smart: 'App Auto', curve: 'Smart Temp Curve', manual: 'Manual Fixed %' }
const SETTING_UNITS = { failsafeCpu: ' °C', failsafeAmbient: ' °C', minimumPercent: '%', hysteresis: ' °C', pollIntervalSeconds: ' s' }

const get = (id) => document.getElementById(id)
const all = (selector) => [...document.querySelectorAll(selector)]

let status = null
let view = 'overview'
let range = 900
let curveDraft = null
let manualBusy = false
let settingsDirty = false
let toastTimer
let sequence = 0

async function request(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error ?? 'The app did not answer')
  return data
}

function toast(message, level = 'info') {
  const element = get('toast')
  element.textContent = message
  element.dataset.level = level
  element.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (element.hidden = true), level === 'error' ? 6000 : 2500)
}

async function change(path, body, message) {
  sequence += 1
  try {
    const data = await request(path, body)
    sequence += 1
    status = data
    if (message) toast(message)
    return true
  } catch (error) {
    toast(error.name === 'TimeoutError' || error instanceof TypeError ? 'Could not reach the app. The change was not confirmed.' : error.message, 'error')
    return false
  }
}

function number(value, digits = 0) {
  return value === null || value === undefined ? '–' : value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function setBar(id, ratio) {
  get(id).style.width = `${Math.min(100, Math.max(0, ratio * 100))}%`
}

function setNote(id, text, level = '') {
  const element = get(id)
  element.textContent = text
  element.className = level ? `level-${level}` : ''
}

function gigabytes(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

function duration(seconds) {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return [days && `${days} d`, (days || hours) && `${hours} h`, `${minutes} min`].filter(Boolean).join(' ')
}

function setConnection(state, text) {
  const element = get('connection')
  element.dataset.state = state
  if (element.lastElementChild.textContent !== text) element.lastElementChild.textContent = text
  document.body.classList.toggle('offline', state === 'error' && text === 'Offline')
}

function setAlert(title, text, level = 'critical') {
  const element = get('alert')
  element.hidden = !title
  element.dataset.level = level
  if (get('alert-title').textContent !== title) get('alert-title').textContent = title
  if (get('alert-text').textContent !== text) get('alert-text').textContent = text
}

const curvePlot = new CurvePlot(get('curve-plot'), {
  editable: true,
  onChange: (points) => {
    curveDraft = points
    renderCurveInputs()
  },
})
const smartPlot = new CurvePlot(get('smart-plot'))

function sameCurve(first, second) {
  return JSON.stringify(first) === JSON.stringify(second)
}

function renderCurveInputs() {
  const points = curveDraft ?? status.curve
  const container = get('curve-points')
  if (container.children.length !== points.length) {
    container.replaceChildren(...points.map((point, index) => pointRow(index)))
  }
  points.forEach((point, index) => {
    const [temp, speed] = container.children[index].querySelectorAll('input')
    if (document.activeElement !== temp) temp.value = point.temp
    if (document.activeElement !== speed) speed.value = point.speed
    container.children[index].querySelector('button').disabled = points.length <= 2
  })
  const dirty = curveDraft !== null && !sameCurve(curveDraft, status.curve)
  get('curve-save').disabled = !dirty
  get('curve-discard').disabled = !dirty
  get('curve-add').disabled = points.length >= 10
}

function pointRow(index) {
  const row = node('div', 'point')
  const field = (key, unit, name) => {
    const label = node('label')
    const input = node('input')
    input.type = 'number'
    input.inputMode = 'numeric'
    input.setAttribute('aria-label', `Point ${index + 1} ${name}`)
    input.addEventListener('change', () => {
      const points = curveDraft ?? status.curve
      const value = Number(input.value)
      if (input.value !== '' && Number.isFinite(value)) curvePlot.move(index, { ...points[index], [key]: Math.round(value) })
      input.value = (curveDraft ?? status.curve)[index][key]
    })
    label.append(input, unit)
    return label
  }
  const remove = node('button', '', '×')
  remove.type = 'button'
  remove.setAttribute('aria-label', `Remove point ${index + 1}`)
  remove.addEventListener('click', () => {
    curveDraft = (curveDraft ?? status.curve).filter((point, position) => position !== index)
    get('curve-points').replaceChildren()
    renderCurve()
  })
  row.append(field('temp', '°C', 'temperature'), '→', field('speed', '%', 'fan speed'), remove)
  return row
}

function renderCurve() {
  curvePlot.set(curveDraft ?? status.curve, status.controlTemperature)
  renderCurveInputs()
}

function renderManual() {
  const slider = get('manual-slider')
  const minimum = status.settings.minimumPercent
  slider.min = minimum
  if (!manualBusy) slider.value = status.manualPercent
  paintSlider(slider)
  get('manual-value').textContent = slider.value
  get('manual-hint').textContent = `The lowest speed allowed is ${minimum}%, so the fan stays clear of its ${number(status.fan.lowerCritical)} RPM critical limit.`
  for (const button of all('#presets button')) {
    button.disabled = Number(button.dataset.percent) < minimum
    button.setAttribute('aria-pressed', String(Number(button.dataset.percent) === Number(slider.value)))
  }
}

function paintSlider(slider) {
  slider.style.setProperty('--fill', `${((slider.value - slider.min) / (slider.max - slider.min)) * 100}%`)
}

function targetNote() {
  if (status.controlReason === 'failsafe') return ['Failsafe active', 'critical']
  if (status.controlReason === 'fallback') return ['BMC in control: no CPU temperature', 'warning']
  if (status.pending) return [status.bmc.error ? 'Not applied' : 'Applying', 'warning']
  return [MODE_NAMES[status.mode], '']
}

function renderOverview() {
  const { fan, cpu, ambient, settings } = status
  get('fan-rpm').textContent = number(fan.rpm)
  get('fan-gauge').style.strokeDasharray = `${Math.min(100, ((fan.rpm ?? 0) / FAN_MAXIMUM) * 100)} 200`
  get('fan-gauge').style.opacity = fan.rpm ? 1 : 0
  if (fan.rpm !== null && fan.rpm <= fan.lowerCritical) setNote('fan-note', 'Critically slow', 'critical')
  else setNote('fan-note', fan.rpm === null ? 'No reading' : '')

  get('cpu-temp').textContent = number(cpu.value)
  setBar('cpu-bar', (cpu.value ?? 0) / 100)
  if (cpu.value === null) setNote('cpu-note', 'No sensor found', 'warning')
  else if (cpu.value >= settings.failsafeCpu) setNote('cpu-note', 'Over the failsafe limit', 'critical')
  else setNote('cpu-note', `Failsafe at ${settings.failsafeCpu} °C`)

  get('ambient-temp').textContent = number(ambient.value)
  setBar('ambient-bar', (ambient.value ?? 0) / ambient.critical)
  if (ambient.value === null) setNote('ambient-note', 'No reading', 'warning')
  else if (ambient.value >= settings.failsafeAmbient) setNote('ambient-note', 'Over the failsafe limit', 'critical')
  else if (ambient.value >= ambient.warning) setNote('ambient-note', `Over the ${ambient.warning} °C warning`, 'warning')
  else setNote('ambient-note', `Warning ${ambient.warning} °C, critical ${ambient.critical} °C`)

  const automatic = status.targetPercent === null
  get('target').textContent = automatic ? 'BMC Auto' : status.targetPercent
  get('target').classList.toggle('word', automatic)
  get('target-unit').hidden = automatic
  setBar('target-bar', (status.targetPercent ?? 0) / 100)
  setNote('target-note', ...targetNote())

  for (const button of all('#modes button')) button.setAttribute('aria-checked', String(button.dataset.mode === status.mode))
  for (const panel of all('[data-panel]')) panel.hidden = panel.dataset.panel !== status.mode

  if (status.mode === 'curve') renderCurve()
  if (status.mode === 'manual') renderManual()
  if (status.mode === 'smart') {
    const driver = status.smartDriver === 'ambient' ? 'The warm air entering the server is setting the speed now.' : 'CPU temperature is setting the speed now.'
    get('smart-text').textContent = `The app picks the fan speed from CPU temperature, how fast it is rising, and ambient temperature. It speeds up at once and slows down gradually. ${driver}`
    smartPlot.set(status.smartCurve, status.smartTemperature)
  }

  get('voltages').replaceChildren(
    ...status.voltages.map((voltage) => {
      const cell = node('div', 'cell')
      const bad = voltage.status && !['ok', 'na'].includes(voltage.status)
      cell.append(node('span', '', voltage.name), node('strong', bad ? 'level-critical' : '', voltage.value === null ? '–' : `${number(voltage.value, 2)} V`))
      if (bad) cell.append(node('span', 'level-critical', 'Out of range'))
      return cell
    }),
  )
}

function definitions(id, rows) {
  get(id).replaceChildren(
    ...rows.map(([name, value]) => {
      const row = node('div')
      row.append(node('dt', '', name), node('dd', '', value ?? 'Not available'))
      return row
    }),
  )
}

function sensorState(state) {
  if (state === 'ok') return ['OK', '']
  if (state === 'na') return ['Not present', '']
  if (state === 'nc') return ['Warning', 'level-warning']
  if (state === 'cr' || state === 'nr') return ['Critical', 'level-critical']
  return [state, '']
}

function renderMachine() {
  const { machine, cpu, sensors } = status
  get('load').textContent = number(machine.cpuLoad)
  setBar('load-bar', (machine.cpuLoad ?? 0) / 100)
  setNote('load-note', `Load average ${machine.loadAverage.map((value) => value.toFixed(2)).join('  ')}`)
  for (const key of ['memory', 'storage']) {
    const usage = machine[key]
    const ratio = usage ? usage.used / usage.total : null
    get(key).textContent = ratio === null ? '–' : number(ratio * 100)
    setBar(`${key}-bar`, ratio ?? 0)
    setNote(`${key}-note`, usage ? `${gigabytes(usage.used)} of ${gigabytes(usage.total)}` : 'Not available')
  }
  definitions('system', [
    ['Hostname', machine.hostname],
    ['Model', machine.model],
    ['Processor', machine.processor],
    ['Threads', String(machine.threads)],
    ['Kernel', machine.kernel],
    ['Uptime', duration(machine.uptimeSeconds)],
  ])
  definitions('cores', cpu.readings.length ? cpu.readings.map((reading) => [reading.name, `${number(reading.value)} °C`]) : [['CPU temperature', null]])
  get('sensor-rows').replaceChildren(
    ...sensors.map((sensor) => {
      const row = node('tr')
      const units = { 'degrees C': '°C', Volts: 'V' }
      const reading = sensor.value === null ? (sensor.unit === 'discrete' ? sensor.raw : '–') : `${sensor.value.toLocaleString('en-US')} ${units[sensor.unit] ?? sensor.unit}`
      row.append(node('td', '', sensor.name), node('td', '', reading), node('td', ...sensorState(sensor.status).reverse()))
      return row
    }),
  )
}

const settingsForm = get('settings')

function renderSettings() {
  if (!settingsDirty) {
    for (const [name, value] of Object.entries(status.settings)) settingsForm.elements[name].value = value
  }
  for (const input of settingsForm.querySelectorAll('input[type="range"]')) {
    paintSlider(input)
    input.nextElementSibling.textContent = `${input.value}${SETTING_UNITS[input.name]}`
  }
  get('settings-save').disabled = !settingsDirty
  get('settings-discard').disabled = !settingsDirty
}

function renderState() {
  const { bmc, failsafe, machine } = status
  get('host-line').textContent = [machine.hostname, machine.model].filter(Boolean).join(' · ')
  if (bmc.starting) setConnection('waiting', 'Reading sensors')
  else if (bmc.connected) setConnection('connected', 'Connected')
  else setConnection('error', 'BMC error')

  if (failsafe.active) {
    const source = [failsafe.cpu && 'CPU', failsafe.ambient && 'ambient'].filter(Boolean).join(' and ')
    const action = status.settings.failsafeAction === 'max' ? 'The fan is set to 100%' : 'The fan was handed to the BMC'
    setAlert('Failsafe active', `High ${source} temperature. ${action} until it cools down.`)
  } else if (bmc.error) setAlert('The BMC is not answering', bmc.error)
  else if (status.controlReason === 'fallback') setAlert('CPU temperature is not available', 'Without it the app cannot protect the server, so the BMC controls the fan.', 'warning')
  else setAlert('', '')
}

function render() {
  if (!status) return
  renderState()
  if (view === 'overview') renderOverview()
  if (view === 'machine') renderMachine()
  if (view === 'settings') renderSettings()
}

const style = getComputedStyle(document.documentElement)
const color = (name) => style.getPropertyValue(`--${name}`).trim()
const charts = {
  temperature: new LineChart(get('chart-temperature'), {
    unit: '°C',
    maximum: 100,
    step: 25,
    series: [
      { key: 'cpu', name: 'CPU', color: color('cpu') },
      { key: 'ambient', name: 'Ambient', color: color('ambient') },
    ],
  }),
  rpm: new LineChart(get('chart-rpm'), { unit: 'RPM', maximum: 6000, step: 1500, series: [{ key: 'rpm', name: 'Fan 1', color: color('fan') }] }),
  target: new LineChart(get('chart-target'), { unit: '%', maximum: 100, step: 25, series: [{ key: 'target', name: 'Target', color: color('target'), missing: 'BMC Auto' }] }),
  load: new LineChart(get('chart-load'), { unit: '%', maximum: 100, step: 25, series: [{ key: 'load', name: 'CPU load', color: color('load') }] }),
}
charts.target.empty.textContent = 'The BMC controls the fan, so there is no target to show'

async function loadHistory() {
  if (view !== 'charts') return
  const requested = range
  for (const button of all('#ranges button')) button.setAttribute('aria-checked', String(Number(button.dataset.range) === range))
  try {
    const data = await request(`api/history?range=${requested}`)
    if (requested !== range) return
    for (const chart of Object.values(charts)) chart.set(data)
    const cells = (point) => [clock(point.time, true), ...['cpu', 'ambient', 'rpm', 'target', 'load'].map((key) => (point[key] === null ? (key === 'target' ? 'BMC Auto' : '–') : point[key].toLocaleString('en-US')))]
    get('history-rows').replaceChildren(
      ...data.points.toReversed().map((point) => {
        const row = node('tr')
        row.append(...cells(point).map((text) => node('td', '', text)))
        return row
      }),
    )
  } catch {
    return
  }
}

async function poll() {
  const started = sequence
  try {
    const data = await request('api/status')
    if (started === sequence) status = data
    render()
  } catch {
    setConnection('error', 'Offline')
  }
  setTimeout(poll, POLL_INTERVAL)
}

function show(name) {
  view = name
  for (const section of all('.view')) section.hidden = section.id !== `view-${name}`
  for (const button of all('.dock button')) {
    if (button.dataset.view === name) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  }
  render()
  loadHistory()
}

for (const button of all('.dock button')) {
  button.addEventListener('click', () => {
    history.replaceState(null, '', `#${button.dataset.view}`)
    show(button.dataset.view)
    scrollTo(0, 0)
  })
}

for (const button of all('#modes button')) {
  button.addEventListener('click', async () => {
    if (!status || button.dataset.mode === status.mode) return
    await change('api/mode', { mode: button.dataset.mode }, `${MODE_NAMES[button.dataset.mode]} is on`)
    render()
  })
}

for (const button of all('#ranges button')) {
  button.addEventListener('click', () => {
    range = Number(button.dataset.range)
    loadHistory()
  })
}

get('manual-slider').addEventListener('input', () => {
  manualBusy = true
  renderManual()
})

async function saveManual(percent) {
  manualBusy = true
  get('manual-slider').value = percent
  renderManual()
  await change('api/manual', { percent }, `Fan speed set to ${percent}%`)
  manualBusy = false
  render()
}

get('manual-slider').addEventListener('change', (event) => saveManual(Number(event.target.value)))
for (const button of all('#presets button')) button.addEventListener('click', () => saveManual(Number(button.dataset.percent)))

get('curve-add').addEventListener('click', () => {
  const points = curveDraft ?? status.curve
  const edges = [{ temp: 20 }, ...points, { temp: 90 }]
  let widest = 1
  for (let index = 2; index < edges.length; index += 1) {
    if (edges[index].temp - edges[index - 1].temp > edges[widest].temp - edges[widest - 1].temp) widest = index
  }
  const temp = Math.round((edges[widest].temp + edges[widest - 1].temp) / 2)
  curvePlot.add({ temp, speed: Math.round(speedAt(points, temp)) })
})

get('curve-discard').addEventListener('click', () => {
  curveDraft = null
  get('curve-points').replaceChildren()
  renderCurve()
})

get('curve-save').addEventListener('click', async () => {
  if (!curveDraft) return
  const sent = curveDraft
  const saved = await change('api/curve', { curve: sent }, 'Curve saved')
  if (saved && curveDraft === sent) curveDraft = null
  render()
})

settingsForm.addEventListener('input', () => {
  settingsDirty = true
  renderSettings()
})

get('settings-discard').addEventListener('click', () => {
  settingsDirty = false
  renderSettings()
})

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const values = Object.fromEntries(new FormData(settingsForm))
  const body = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, name === 'failsafeAction' ? value : Number(value)]))
  if (await change('api/settings', body, 'Settings saved')) settingsDirty = false
  render()
})

const initial = location.hash.slice(1)
show(['overview', 'charts', 'machine', 'settings'].includes(initial) ? initial : 'overview')
poll()
setInterval(loadHistory, HISTORY_INTERVAL)
