import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { ConfigStore, ValidationError, validateCurve, validateManual, validateMode, validateSettings } from './config.js'
import { Controller } from './controller.js'
import { History } from './history.js'
import { Ipmi } from './ipmi.js'
import { SystemMonitor } from './system.js'

const PORT = Number(process.env.PORT || 8080)
const DATA_DIR = process.env.DATA_DIR || '/data'
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public')
const RANGES = [900, 3600, 21600, 86400]

const config = new ConfigStore(DATA_DIR)
const history = new History()
const ipmi = new Ipmi()
const controller = new Controller({ config, ipmi, system: new SystemMonitor(DATA_DIR), history })
const app = express()

app.disable('x-powered-by')
app.use((request, response, next) => {
  response.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  next()
})
app.use('/api', (request, response, next) => {
  response.set('Cache-Control', 'no-store')
  next()
})
app.use(express.json({ limit: '16kb' }))

app.get('/healthz', (request, response) => {
  response.status(controller.healthy() ? 200 : 503).json({ healthy: controller.healthy() })
})

app.get('/api/status', (request, response) => response.json(controller.status()))

app.get('/api/history', (request, response) => {
  const range = Number(request.query.range ?? 3600)
  if (!RANGES.includes(range)) throw new ValidationError(`Range must be one of: ${RANGES.join(', ')}`)
  response.json(history.query(range))
})

app.post('/api/mode', (request, response) => {
  controller.configure({ mode: validateMode(request.body?.mode) })
  response.json(controller.status())
})

app.post('/api/manual', (request, response) => {
  const minimum = config.value.settings.minimumPercent
  controller.configure({ manualPercent: validateManual(request.body?.percent, minimum) })
  response.json(controller.status())
})

app.post('/api/curve', (request, response) => {
  const curve = Array.isArray(request.body) ? request.body : request.body?.curve
  controller.configure({ curve: validateCurve(curve) })
  response.json(controller.status())
})

app.post('/api/settings', (request, response) => {
  controller.configure({ settings: validateSettings(request.body) })
  response.json(controller.status())
})

app.use('/api', (request, response) => response.status(404).json({ error: 'Not found' }))
app.use(express.static(PUBLIC_DIR, { maxAge: 0 }))
app.use((error, request, response, next) => {
  if (response.headersSent) return next(error)
  if (error instanceof ValidationError) return response.status(400).json({ error: error.message })
  if (error.status >= 400 && error.status < 500) return response.status(error.status).json({ error: 'Invalid request' })
  console.error(error)
  return response.status(500).json({ error: 'The change could not be saved' })
})

const server = app.listen(PORT, '0.0.0.0', () => console.log(`IMM2 Fan Control listening on port ${PORT}`))

let exiting = false

async function shutdown(code) {
  if (exiting) return
  exiting = true
  server.close()
  const restored = await controller.stop()
  console.log(restored ? 'BMC automatic control restored' : 'BMC automatic control could not be restored')
  process.exit(restored ? code : 1)
}

process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))
process.on('uncaughtException', (error) => {
  console.error(error)
  shutdown(1)
})
process.on('unhandledRejection', (error) => {
  console.error(error)
  shutdown(1)
})

controller.loop()
