import { Suspense, useLayoutEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import CookieConsent from './components/common/CookieConsent'
import LoadingScreen from './components/common/LoadingScreen'
import RouteErrorBoundary from './components/common/RouteErrorBoundary'
import { lazyWithRetry } from './lib/lazyWithRetry'
import SeoManager from './components/common/SeoManager'
import ProtectedDashboardRoute from './components/dashboard/ProtectedDashboardRoute'

const HomePage = lazyWithRetry(() => import('./pages/public/HomePage'))
const ExploreResourcesPage = lazyWithRetry(() => import('./pages/public/ExploreResourcesPage'))
const AboutKidsTechGlobalPage = lazyWithRetry(() => import('./pages/public/AboutKidsTechGlobalPage'))
const LoginPage = lazyWithRetry(() => import('./pages/public/LoginPage'))
const ForgotPasswordPage = lazyWithRetry(() => import('./pages/public/ForgotPasswordPage'))
const AccountRegistrationPage = lazyWithRetry(() => import('./pages/public/AccountRegistrationPage'))
const TeacherRegistrationPage = lazyWithRetry(() => import('./pages/platform-admin/TeacherRegistrationPage'))
const PlatformClassStudentsPage = lazyWithRetry(() => import('./pages/platform-admin/PlatformClassStudentsPage'))
const PlatformAdminLoginPage = lazyWithRetry(() => import('./pages/platform-admin/PlatformAdminLoginPage'))
const StudentDetailPage = lazyWithRetry(() => import('./pages/school-admin/StudentDetailPage'))
const UnifiedDashboard = lazyWithRetry(() => import('./pages/dashboard/UnifiedDashboard'))
const TeacherInvitationAcceptancePage = lazyWithRetry(() => import('./pages/public/TeacherInvitationAcceptancePage'))
const LegalPolicyPage = lazyWithRetry(() => import('./pages/public/LegalPolicyPage'))

const ScrollToTop = () => {
  const { pathname, hash } = useLocation()

  useLayoutEffect(() => {
    if (hash) {
      const target = document.getElementById(decodeURIComponent(hash.slice(1)))
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' })
        return
      }
    }

    document.documentElement.scrollTop = 0
    document.body.scrollTop = 0
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [pathname, hash])

  return null
}

const App = () => (
  <>
    <ScrollToTop />
    <SeoManager />
    <Suspense fallback={<LoadingScreen message='Loading page...' />}>
      <RouteErrorBoundary>
        <Routes>
        <Route path='/' element={<HomePage />} />
        <Route path='/explore-resources' element={<ExploreResourcesPage />} />
        <Route path='/about-kidstech' element={<AboutKidsTechGlobalPage />} />
        <Route path='/legal/:document' element={<LegalPolicyPage />} />
        <Route path='/login' element={<LoginPage />} />
        <Route path='/teacher-invitation/:token' element={<TeacherInvitationAcceptancePage />} />
        <Route path='/dashboard' element={<UnifiedDashboard />} />
        <Route path='/teacher/dashboard' element={<Navigate to='/dashboard' replace />} />
        <Route path='/forgot-password' element={<ForgotPasswordPage />} />
        <Route path='/register' element={<Navigate to='/register/student' replace />} />
        <Route path='/register/:accountType' element={<AccountRegistrationPage />} />
        <Route path='/schools/:schoolId/admin' element={<Navigate to='/dashboard' replace />} />
        <Route path='/students/:id' element={<ProtectedDashboardRoute role='school_admin'><StudentDetailPage /></ProtectedDashboardRoute>} />
        <Route path='/student/dashboard' element={<Navigate to='/dashboard' replace />} />
        <Route path='/school-admin' element={<Navigate to='/dashboard' replace />} />
        <Route path='/platform-admin/login' element={<PlatformAdminLoginPage />} />
        <Route path='/ktg-control-room' element={<Navigate to='/platform-admin/login' replace />} />
        <Route path='/ktg-control-room/dashboard' element={<Navigate to='/dashboard' replace />} />
        <Route path='/ktg-control-room/teacher-registration' element={<ProtectedDashboardRoute role='platform_admin'><TeacherRegistrationPage /></ProtectedDashboardRoute>} />
        <Route path='/ktg-control-room/schools/:schoolId/classes/:classId/students' element={<ProtectedDashboardRoute role='platform_admin'><PlatformClassStudentsPage /></ProtectedDashboardRoute>} />
        <Route path='/ktg-control-room/schools/:schoolId/classes/:classId/students/:studentId' element={<ProtectedDashboardRoute role='platform_admin'><PlatformClassStudentsPage /></ProtectedDashboardRoute>} />
        <Route path='*' element={<Navigate to='/' replace />} />
        </Routes>
      </RouteErrorBoundary>
    </Suspense>
    <CookieConsent />
  </>
)

export default App
