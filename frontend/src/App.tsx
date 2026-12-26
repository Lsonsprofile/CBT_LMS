import { useLayoutEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import HomePage from './pages/public/HomePage'
import ExploreResourcesPage from './pages/public/ExploreResourcesPage'
import AboutKidsTechGlobalPage from './pages/public/AboutKidsTechGlobalPage'
import LoginPage from './pages/public/LoginPage'
import ForgotPasswordPage from './pages/public/ForgotPasswordPage'
import AccountRegistrationPage from './pages/public/AccountRegistrationPage'
import SchoolAdminDashboard from './pages/school-admin/SchoolAdminDashboard'
import PlatformAdminDashboard from './pages/platform-admin/PlatformAdminDashboard'
import TeacherRegistrationPage from './pages/platform-admin/TeacherRegistrationPage'
import PlatformAdminLoginPage from './pages/platform-admin/PlatformAdminLoginPage'
import StudentDetailPage from './pages/school-admin/StudentDetailPage'
import StudentDashboard from './pages/student/StudentDashboard'
import TeacherInvitationAcceptancePage from './pages/public/TeacherInvitationAcceptancePage'
import TeacherDashboard from './pages/teacher/TeacherDashboard'
import LegalPolicyPage from './pages/public/LegalPolicyPage'
import ProtectedDashboardRoute from './components/dashboard/ProtectedDashboardRoute'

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
    <Routes>
      <Route path='/' element={<HomePage />} />
      <Route path='/explore-resources' element={<ExploreResourcesPage />} />
      <Route path='/about-kidstech' element={<AboutKidsTechGlobalPage />} />
      <Route path='/legal/:document' element={<LegalPolicyPage />} />
      <Route path='/login' element={<LoginPage />} />
      <Route path='/teacher-invitation/:token' element={<TeacherInvitationAcceptancePage />} />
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
  </>
)

export default App
