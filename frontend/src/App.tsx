import { lazy, Suspense, useLayoutEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import ProtectedDashboardRoute from './components/dashboard/ProtectedDashboardRoute'
import CookieConsent from './components/common/CookieConsent'
import LoadingScreen from './components/common/LoadingScreen'
import SeoManager from './components/common/SeoManager'

const HomePage = lazy(() => import('./pages/public/HomePage'))
const ExploreResourcesPage = lazy(() => import('./pages/public/ExploreResourcesPage'))
const AboutKidsTechGlobalPage = lazy(() => import('./pages/public/AboutKidsTechGlobalPage'))
const LoginPage = lazy(() => import('./pages/public/LoginPage'))
const ForgotPasswordPage = lazy(() => import('./pages/public/ForgotPasswordPage'))
const AccountRegistrationPage = lazy(() => import('./pages/public/AccountRegistrationPage'))
const SchoolAdminDashboard = lazy(() => import('./pages/school-admin/SchoolAdminDashboard'))
const PlatformAdminDashboard = lazy(() => import('./pages/platform-admin/PlatformAdminDashboard'))
const TeacherRegistrationPage = lazy(() => import('./pages/platform-admin/TeacherRegistrationPage'))
const PlatformAdminLoginPage = lazy(() => import('./pages/platform-admin/PlatformAdminLoginPage'))
const StudentDetailPage = lazy(() => import('./pages/school-admin/StudentDetailPage'))
const StudentDashboard = lazy(() => import('./pages/student/StudentDashboard'))
const UnifiedDashboard = lazy(() => import('./pages/dashboard/UnifiedDashboard'))
const TeacherInvitationAcceptancePage = lazy(() => import('./pages/public/TeacherInvitationAcceptancePage'))
const TeacherDashboard = lazy(() => import('./pages/teacher/TeacherDashboard'))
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
        <Route path='/teacher/dashboard' element={<ProtectedDashboardRoute role='teacher'><TeacherDashboard /></ProtectedDashboardRoute>} />
        <Route path='/forgot-password' element={<ForgotPasswordPage />} />
        <Route path='/register' element={<Navigate to='/register/student' replace />} />
        <Route path='/register/:accountType' element={<AccountRegistrationPage />} />
        <Route path='/schools/:schoolId/admin' element={<ProtectedDashboardRoute role='school_admin'><SchoolAdminDashboard /></ProtectedDashboardRoute>} />
        <Route path='/students/:id' element={<ProtectedDashboardRoute role='school_admin'><StudentDetailPage /></ProtectedDashboardRoute>} />
        <Route path='/student/dashboard' element={<ProtectedDashboardRoute role='student'><StudentDashboard /></ProtectedDashboardRoute>} />
        <Route path='/school-admin' element={<ProtectedDashboardRoute role='school_admin'><SchoolAdminDashboard /></ProtectedDashboardRoute>} />
        <Route path='/platform-admin/login' element={<PlatformAdminLoginPage />} />
        <Route path='/ktg-control-room' element={<Navigate to='/platform-admin/login' replace />} />
        <Route path='/ktg-control-room/dashboard' element={<ProtectedDashboardRoute role='platform_admin'><PlatformAdminDashboard /></ProtectedDashboardRoute>} />
        <Route path='/ktg-control-room/teacher-registration' element={<ProtectedDashboardRoute role='platform_admin'><TeacherRegistrationPage /></ProtectedDashboardRoute>} />
        <Route path='*' element={<Navigate to='/' replace />} />
      </Routes>
    </Suspense>
    <CookieConsent />
  </>
)

export default App
