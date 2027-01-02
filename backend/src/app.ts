import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import * as Sentry from '@sentry/node'
import { rateLimit } from 'express-rate-limit'
import registrationRoutes from './routes/registration.js'
import prototypeRoutes from './routes/prototype.js'
import platformAuthRoutes from './routes/platform-auth.js'
import platformSchoolRoutes from './routes/platform-schools.js'
import platformSchoolAdminRoutes from './routes/platform-school-admins.js'
import authRoutes from './routes/auth.js'
import dashboardRoutes from './routes/dashboard.js'
import schoolAdminRoutes from './routes/school-admin.js'
import platformStatsRoutes from './routes/platform-stats.js'
import platformTeacherRoutes from './routes/platform-teachers.js'
import platformAccessControlRoutes from './routes/platform-access-control.js'
import platformAcademicRoutes from './routes/platform-academic.js'
import platformAuditLogRoutes from './routes/platform-audit-logs.js'
import schoolAdminAcademicRoutes from './routes/school-admin-academic.js'
import schoolAdminTimetableRoutes from './routes/school-admin-timetable.js'
import studentRoutes from './routes/student.js'
import teacherRoutes from './routes/teacher.js'
import messagingRoutes from './routes/messages.js'
import examinationRoutes from './routes/examinations.js'
import platformExaminationRoutes from './routes/platform-examinations.js'
import { errorHandler, notFoundHandler } from './middleware/error-handler.js'

const app = express()
const allowedOrigin = process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173'

app.disable('x-powered-by')
app.use(helmet({
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  contentSecurityPolicy: {
    directives: {
      'script-src': ["'self'", 'https://accounts.google.com/gsi/client'],
      'frame-src': ["'self'", 'https://accounts.google.com/gsi/'],
      'connect-src': ["'self'", 'https://accounts.google.com/gsi/'],
      'style-src': ["'self'", "'unsafe-inline'", 'https://accounts.google.com/gsi/style'],
    },
  },
}))
app.use(cors({ origin: allowedOrigin, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization'] }))
app.use(express.json({ limit: '20kb', strict: true }))
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
}))
app.get('/api/health', (_request, response) => response.json({ status: 'ok' }))
app.use('/api/prototype', prototypeRoutes)
app.use('/api', registrationRoutes)
app.use('/api/auth', authRoutes)
app.use('/api/dashboard', dashboardRoutes)
app.use('/api/platform/auth', platformAuthRoutes)
app.use('/api/platform/schools', platformSchoolRoutes)
app.use('/api/platform/statistics', platformStatsRoutes)
app.use('/api/platform/teachers', platformTeacherRoutes)
app.use('/api/platform/access-control', platformAccessControlRoutes)
app.use('/api/platform/academic', platformAcademicRoutes)
app.use('/api/platform/examinations', platformExaminationRoutes)
app.use('/api/platform/audit-logs', platformAuditLogRoutes)
app.use('/api/platform/school-admin-applications', platformSchoolAdminRoutes)
app.use('/api/school-admin', schoolAdminRoutes)
app.use('/api/school-admin/academic', schoolAdminAcademicRoutes)
app.use('/api/school-admin/timetable', schoolAdminTimetableRoutes)
app.use('/api/student', studentRoutes)
app.use('/api/examinations', examinationRoutes)
app.use('/api/teacher', teacherRoutes)
app.use('/api/messages', messagingRoutes)

// Unknown API paths must return a deliberate 404 before Sentry and error middleware.
app.use('/api', notFoundHandler)

// Sentry must be registered after routes and before the application's error handler.
Sentry.setupExpressErrorHandler(app)
app.use(errorHandler)

export default app
