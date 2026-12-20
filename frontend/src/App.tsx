import { Navigate, Route, Routes } from 'react-router-dom'
import HomePage from './pages/public/HomePage'
import LoginPage from './pages/public/LoginPage'
import ForgotPasswordPage from './pages/public/ForgotPasswordPage'
import AccountRegistrationPage from './pages/public/AccountRegistrationPage'
import SchoolAdminDashboard from './pages/school-admin/SchoolAdminDashboard'
import PlatformAdminDashboard from './pages/platform-admin/PlatformAdminDashboard'

const App = () => {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/register" element={<AccountRegistrationPage />} />
      <Route path="/register/student" element={<Navigate to="/register" replace />} />
      <Route path="/school-admin" element={<SchoolAdminDashboard />} />
      <Route path="/platform-admin" element={<PlatformAdminDashboard />} />
      <Route path="/platform-admin/schools" element={<PlatformAdminDashboard />} />
    </Routes>
  )
}

export default App
