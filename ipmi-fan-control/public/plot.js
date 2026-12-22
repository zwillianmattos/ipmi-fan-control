const NAMESPACE = 'http://www.w3.org/2000/svg'

export function svg(tag, attributes = {}, text) {
  const element = document.createElementNS(NAMESPACE, tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  if (text !== undefined) element.textContent = text
  return element
}

export function node(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

const TEMP_MIN = 20
const TEMP_MAX = 90
const SPEED_MIN = 15
const PLOT_HEIGHT = 300
const MARGIN = { top: 26, right: 26, bottom: 34, left: 50 }

export function speedAt(points, temperature) {
  if (temperature <= points[0].temp) return points[0].speed
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]
    const to = points[index]
    if (temperature <= to.temp) {
      return from.speed + ((temperature - from.temp) / (to.temp - from.temp)) * (to.speed - from.speed)
    }
  }
  return points.at(-1).speed
}

export class CurvePlot {
  constructor(container, { editable = false, onChange } = {}) {
    this.container = container
    this.editable = editable
    this.onChange = onChange
    this.points = []
    this.temperature = null
    this.dragging = null
    this.releasedAt = 0
    new ResizeObserver(() => this.draw()).observe(container)
    if (editable) {
      window.addEventListener('pointermove', (event) => this.drag(event))
      window.addEventListener('pointerup', () => this.release())
      window.addEventListener('pointercancel', () => this.release())
    }
  }

  set(points, temperature) {
    if (this.dragging !== null) return
    this.points = points
    this.temperature = temperature
    this.draw()
  }

  x(temp) {
    return MARGIN.left + ((temp - TEMP_MIN) / (TEMP_MAX - TEMP_MIN)) * (this.width - MARGIN.left - MARGIN.right)
  }

  y(speed) {
    return MARGIN.top + (1 - speed / 100) * (PLOT_HEIGHT - MARGIN.top - MARGIN.bottom)
  }

  locate(event) {
    const box = this.container.getBoundingClientRect()
    const temp = TEMP_MIN + ((event.clientX - box.left - MARGIN.left) / (this.width - MARGIN.left - MARGIN.right)) * (TEMP_MAX - TEMP_MIN)
    const speed = (1 - (event.clientY - box.top - MARGIN.top) / (PLOT_HEIGHT - MARGIN.top - MARGIN.bottom)) * 100
    return { temp: Math.round(temp), speed: Math.round(speed) }
  }

  limit(index, point) {
    const before = this.points[index - 1]
    const after = this.points[index + 1]
    return {
      temp: Math.min(after ? after.temp - 1 : TEMP_MAX, Math.max(before ? before.temp + 1 : TEMP_MIN, point.temp)),
      speed: Math.min(after ? after.speed : 100, Math.max(before ? before.speed : SPEED_MIN, point.speed)),
    }
  }

  move(index, point) {
    this.points = this.points.map((current, position) => (position === index ? this.limit(index, point) : current))
    this.draw()
    this.onChange(this.points)
  }

  drag(event) {
    if (this.dragging === null) return
    event.preventDefault()
    this.move(this.dragging, this.locate(event))
  }

  release() {
    if (this.dragging === null) return
    this.dragging = null
    this.releasedAt = Date.now()
  }

  add(point) {
    if (this.points.length >= 10 || point.temp < TEMP_MIN || point.temp > TEMP_MAX) return
    if (this.points.some((current) => current.temp === point.temp)) return
    const points = [...this.points, point].sort((a, b) => a.temp - b.temp)
    const index = points.indexOf(point)
    this.points = points
    this.move(index, point)
  }

  draw() {
    this.width = this.container.clientWidth
    if (!this.width || !this.points.length) return
    const focused = this.container.contains(document.activeElement) ? document.activeElement.dataset?.index : undefined
    const root = svg('svg', { height: PLOT_HEIGHT, viewBox: `0 0 ${this.width} ${PLOT_HEIGHT}`, role: 'group', 'aria-label': 'Fan power by temperature' })
    for (const speed of [0, 25, 50, 75, 100]) {
      root.append(svg('line', { class: 'grid', x1: MARGIN.left, x2: this.width - MARGIN.right, y1: this.y(speed), y2: this.y(speed) }))
      root.append(svg('text', { class: 'tick', x: MARGIN.left - 9, y: this.y(speed) + 4, 'text-anchor': 'end' }, `${speed}%`))
    }
    for (let temp = TEMP_MIN; temp <= TEMP_MAX; temp += this.width < 480 ? 20 : 10) {
      root.append(svg('text', { class: 'tick', x: this.x(temp), y: PLOT_HEIGHT - 11, 'text-anchor': 'middle' }, `${temp}°`))
    }
    const first = this.points[0]
    const last = this.points.at(-1)
    const line = [
      `M${this.x(TEMP_MIN)} ${this.y(first.speed)}`,
      ...this.points.map((point) => `L${this.x(point.temp)} ${this.y(point.speed)}`),
      `L${this.x(TEMP_MAX)} ${this.y(last.speed)}`,
    ].join('')
    root.append(svg('path', { class: 'curve-area', d: `${line}V${this.y(0)}H${this.x(TEMP_MIN)}Z` }))
    root.append(svg('path', { class: 'curve-line', d: line }))
    if (this.editable) {
      root.classList.add('editable')
      root.addEventListener('click', (event) => {
        if (event.target.closest('.handle') || Date.now() - this.releasedAt < 300) return
        this.add(this.locate(event))
      })
    }
    if (this.temperature !== null && this.temperature >= TEMP_MIN && this.temperature <= TEMP_MAX) {
      const x = this.x(this.temperature)
      const right = x < this.width - 110
      root.append(svg('line', { class: 'now-line', x1: x, x2: x, y1: MARGIN.top, y2: this.y(0) }))
      root.append(svg('circle', { class: 'now-dot', cx: x, cy: this.y(speedAt(this.points, this.temperature)), r: 6 }))
      root.append(svg('text', { class: 'now-label', x: x + (right ? 9 : -9), y: this.y(0) - 9, 'text-anchor': right ? 'start' : 'end' }, `Now ${Math.round(this.temperature)} °C`))
    }
    if (this.editable) this.points.forEach((point, index) => root.append(this.handle(point, index)))
    this.container.replaceChildren(root)
    if (focused !== undefined) root.querySelector(`[data-index="${focused}"]`)?.focus()
  }

  handle(point, index) {
    const x = this.x(point.temp)
    const y = this.y(point.speed)
    const group = svg('g', {
      class: 'handle',
      tabindex: 0,
      role: 'slider',
      'data-index': index,
      'aria-label': `Point ${index + 1}`,
      'aria-valuemin': SPEED_MIN,
      'aria-valuemax': 100,
      'aria-valuenow': point.speed,
      'aria-valuetext': `${point.temp} degrees, ${point.speed} percent`,
    })
    group.append(svg('circle', { class: 'hit', cx: x, cy: y, r: 22 }))
    group.append(svg('circle', { class: 'dot', cx: x, cy: y, r: 8 }))
    const anchor = x > this.width - 60 ? 'end' : 'middle'
    const crowded = this.points.some((other, position) => position !== index && Math.abs(this.x(other.temp) - x) < 66)
    const label = svg('text', { x: anchor === 'end' ? this.width - 6 : x, y: y < MARGIN.top + 14 ? y + 27 : y - 17 }, `${point.temp}° · ${point.speed}%`)
    label.style.textAnchor = anchor
    if (crowded) group.classList.add('crowded')
    group.append(label)
    group.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      this.dragging = index
      this.container.setPointerCapture(event.pointerId)
      group.focus()
    })
    group.addEventListener('keydown', (event) => {
      const steps = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] }
      const step = steps[event.key]
      if (!step) return
      event.preventDefault()
      this.move(index, { temp: point.temp + step[0], speed: point.speed + step[1] })
    })
    return group
  }
}

const CHART_MARGIN = { top: 16, right: 14, bottom: 28, left: 50 }

export class LineChart {
  constructor(container, { series, unit, minimum = 0, maximum, step, limit }) {
    this.container = container
    this.options = { series, unit, minimum, maximum, step, limit }
    this.data = null
    this.hover = null
    this.tooltip = node('div', 'tooltip')
    this.tooltip.hidden = true
    this.empty = node('div', 'empty', 'Collecting data')
    container.append(this.empty, this.tooltip)
    container.tabIndex = 0
    container.addEventListener('pointermove', (event) => this.point(event.clientX))
    container.addEventListener('pointerleave', () => this.clear())
    container.addEventListener('blur', () => this.clear())
    container.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || !this.data?.points.length) return
      event.preventDefault()
      const last = this.data.points.length - 1
      const next = (this.hover ?? last) + (event.key === 'ArrowRight' ? 1 : -1)
      this.hover = Math.min(last, Math.max(0, next))
      this.draw()
    })
    new ResizeObserver(() => this.draw()).observe(container)
  }

  set(data, limit) {
    this.data = data
    this.options.limit = limit ?? this.options.limit
    if (this.hover !== null) this.hover = Math.min(this.hover, data.points.length - 1)
    this.draw()
  }

  clear() {
    this.hover = null
    this.draw()
  }

  point(clientX) {
    if (!this.data?.points.length) return
    const box = this.container.getBoundingClientRect()
    const ratio = (clientX - box.left - CHART_MARGIN.left) / (this.width - CHART_MARGIN.left - CHART_MARGIN.right)
    const time = this.data.start + ratio * (this.data.end - this.data.start)
    let best = 0
    this.data.points.forEach((point, index) => {
      if (Math.abs(point.time - time) < Math.abs(this.data.points[best].time - time)) best = index
    })
    this.hover = best
    this.draw()
  }

  draw() {
    const width = this.container.clientWidth
    const height = this.container.clientHeight
    if (!width || !this.data) return
    this.width = width
    const { series, unit, minimum, maximum, step, limit } = this.options
    const { start, end, gap, points } = this.data
    const hasData = points.some((point) => series.some((item) => point[item.key] !== null))
    this.empty.hidden = hasData
    this.container.querySelector('svg')?.remove()
    this.tooltip.hidden = true
    if (!hasData) return
    const x = (time) => CHART_MARGIN.left + ((time - start) / (end - start)) * (width - CHART_MARGIN.left - CHART_MARGIN.right)
    const y = (value) => CHART_MARGIN.top + (1 - (value - minimum) / (maximum - minimum)) * (height - CHART_MARGIN.top - CHART_MARGIN.bottom)
    const root = svg('svg', { height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' })
    for (let value = minimum; value <= maximum; value += step) {
      root.append(svg('line', { class: 'grid', x1: CHART_MARGIN.left, x2: width - CHART_MARGIN.right, y1: y(value), y2: y(value) }))
      root.append(svg('text', { class: 'tick', x: CHART_MARGIN.left - 8, y: y(value) + 4, 'text-anchor': 'end' }, value.toLocaleString('en-US')))
    }
    const labels = width < 420 ? 3 : 5
    for (let index = 0; index < labels; index += 1) {
      const time = start + ((end - start) * index) / (labels - 1)
      const anchor = index === 0 ? 'start' : index === labels - 1 ? 'end' : 'middle'
      root.append(svg('text', { class: 'tick', x: x(time), y: height - 8, 'text-anchor': anchor }, clock(time)))
    }
    if (limit) root.append(svg('line', { class: 'limit', x1: CHART_MARGIN.left, x2: width - CHART_MARGIN.right, y1: y(limit), y2: y(limit) }))
    for (const item of series) {
      let path = ''
      let previous = null
      for (const point of points) {
        const value = point[item.key]
        if (value === null) {
          previous = null
          continue
        }
        const joined = previous && point.time - previous.time <= gap
        const position = `${x(point.time).toFixed(1)} ${y(Math.min(maximum, value)).toFixed(1)}`
        path += joined ? `L${position}` : `M${position}h0.01`
        previous = point
      }
      const line = svg('path', { class: 'series', d: path })
      line.style.stroke = item.color
      root.append(line)
    }
    if (this.hover !== null && points[this.hover]) this.showTooltip(root, points[this.hover], x, y)
    this.container.append(root)
  }

  showTooltip(root, point, x, y) {
    const { series, unit, maximum } = this.options
    const position = x(point.time)
    root.append(svg('line', { class: 'cursor', x1: position, x2: position, y1: CHART_MARGIN.top, y2: root.viewBox.baseVal.height - CHART_MARGIN.bottom }))
    const rows = [node('time', '', clock(point.time, true))]
    for (const item of series) {
      const value = point[item.key]
      if (value !== null) {
        const dot = svg('circle', { cx: position, cy: y(Math.min(maximum, value)), r: 4.5 })
        dot.style.fill = item.color
        root.append(dot)
      }
      const row = node('div')
      const key = node('i')
      key.style.background = item.color
      row.append(key, node('strong', '', value === null ? item.missing ?? 'No data' : `${value.toLocaleString('en-US')} ${unit}`), item.name)
      rows.push(row)
    }
    this.tooltip.replaceChildren(...rows)
    this.tooltip.hidden = false
    const size = this.tooltip.offsetWidth
    const left = position + 14 + size > this.width ? position - 14 - size : position + 14
    this.tooltip.style.left = `${Math.max(4, left)}px`
  }
}

export function clock(time, seconds = false) {
  return new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) })
}
