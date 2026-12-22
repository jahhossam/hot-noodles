import { HashRouter, Route, Routes, Navigate } from 'react-router-dom'
import App from '../App'

export default function AppRouter() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/feed" replace />} />
        <Route path="/*" element={<App />} />
      </Routes>
    </HashRouter>
  )
}
