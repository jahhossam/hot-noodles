import { lazy, Suspense } from 'react'
import { HashRouter, Route, Routes, Navigate } from 'react-router-dom'
import App from '../App'

// This local-only route is removed from production builds by Vite's DEV constant.
const LocalCreatorLibraryPage = import.meta.env.DEV
  ? lazy(() => import('../pages/CreatorLibraryLocalPage.jsx'))
  : null

export default function AppRouter() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/feed" replace />} />
        {import.meta.env.DEV && LocalCreatorLibraryPage && (
          <Route
            path="/__local/creator-library/:creatorId"
            element={
              <Suspense fallback={<div className="boot-screen">Loading local Creator Library…</div>}>
                <LocalCreatorLibraryPage />
              </Suspense>
            }
          />
        )}
        <Route path="/*" element={<App />} />
      </Routes>
    </HashRouter>
  )
}
