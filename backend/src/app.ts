import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import registrationRoutes, { registrationLimiter } from './routes/registration.js'
import { errorHandler } from './middleware/error-handler.js'

const app = express()
const allowedOrigin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173'

app.disable('x-powered-by')
app.use(helmet())
app.use(cors({ origin: allowedOrigin, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type'] }))
app.use(express.json({ limit: '20kb', strict: true }))
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
}))
app.get('/api/health', (_request, response) => response.json({ status: 'ok' }))
app.use('/api', registrationRoutes)
app.use('/api/students', rateLimit(registrationLimiter))
app.use(errorHandler)

export default app