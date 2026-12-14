import { Navigate, Route, Routes } from 'react-router-dom'
import HomePage from './pages/public/HomePage'
import LoginPage from './pages/public/LoginPage'
import ForgotPasswordPage from './pages/public/ForgotPasswordPage'
import StudentRegistrationPage from './pages/public/StudentRegistrationPage'

const App = () => {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/register" element={<StudentRegistrationPage />} />
      <Route path="/register/student" element={<Navigate to="/register" replace />} />
    </Routes>
  )
}

export default App
