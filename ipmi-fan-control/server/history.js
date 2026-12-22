const RETENTION = 24 * 60 * 60 * 1000
const MAXIMUM_POINTS = 300
const FIELDS = ['cpu', 'ambient', 'rpm', 'target', 'load']

function average(points, field) {
  const values = points.map((point) => point[field]).filter((value) => value !== null)
  if (!values.length) return null
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10
}

export class History {
  constructor() {
    this.points = []
  }

  add(point) {
    this.points.push(point)
    const oldest = point.time - RETENTION
    while (this.points.length && this.points[0].time < oldest) this.points.shift()
  }

  query(rangeSeconds) {
    const end = Date.now()
    const start = end - rangeSeconds * 1000
    const points = this.points.filter((point) => point.time >= start)
    if (points.length <= MAXIMUM_POINTS) return { start, end, gap: 60000, points }
    const size = (rangeSeconds * 1000) / MAXIMUM_POINTS
    const buckets = new Map()
    for (const point of points) {
      const key = Math.floor(point.time / size)
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(point)
    }
    const reduced = [...buckets.values()].map((group) => ({
      time: Math.round(group.reduce((sum, point) => sum + point.time, 0) / group.length),
      ...Object.fromEntries(FIELDS.map((field) => [field, average(group, field)])),
    }))
    return { start, end, gap: Math.max(60000, size * 2.5), points: reduced }
  }
}
