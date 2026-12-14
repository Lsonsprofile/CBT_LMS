import { Route, Routes } from 'react-router-dom'
import HomePage from './pages/public/HomePage'
import StudentRegistrationPage from './pages/public/StudentRegistrationPage'

const App = () => {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/register/student" element={<StudentRegistrationPage />} />
    </Routes>
  )
}

export default App
