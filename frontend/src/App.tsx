import { lazy, Suspense, useLayoutEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import CookieConsent from './components/common/CookieConsent'
import LoadingScreen from './components/common/LoadingScreen'
import SeoManager from './components/common/SeoManager'
import ProtectedDashboardRoute from './components/dashboard/ProtectedDashboardRoute'

const HomePage = lazy(() => import('./pages/public/HomePage'))
const ExploreResourcesPage = lazy(() => import('./pages/public/ExploreResourcesPage'))
const AboutKidsTechGlobalPage = lazy(() => import('./pages/public/AboutKidsTechGlobalPage'))
const LoginPage = lazy(() => import('./pages/public/LoginPage'))
const ForgotPasswordPage = lazy(() => import('./pages/public/ForgotPasswordPage'))
const AccountRegistrationPage = lazy(() => import('./pages/public/AccountRegistrationPage'))
const TeacherRegistrationPage = lazy(() => import('./pages/platform-admin/TeacherRegistrationPage'))
const PlatformClassStudentsPage = lazy(() => import('./pages/platform-admin/PlatformClassStudentsPage'))
const PlatformAdminLoginPage = lazy(() => import('./pages/platform-admin/PlatformAdminLoginPage'))
const StudentDetailPage = lazy(() => import('./pages/school-admin/StudentDetailPage'))
const UnifiedDashboard = lazy(() => import('./pages/dashboard/UnifiedDashboard'))
const TeacherInvitationAcceptancePage = lazy(() => import('./pages/public/TeacherInvitationAcceptancePage'))
const LegalPolicyPage = lazy(() => import('./pages/public/LegalPolicyPage'))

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
    </Suspense>
    <CookieConsent />
  </>
)

export default App
