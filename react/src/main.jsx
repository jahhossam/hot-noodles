import React from 'react'
import { createRoot } from 'react-dom/client'
import AppProviders from './app/providers.jsx'
import AppRouter from './app/router.jsx'
import './design-system.css'
import './styles.css'
import './shell.css'
import './feed.css'
import './profiles.css'
import './surfaces.css'
import './theme.css'
import './view-once.css'
import './creator-library.css'

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppProviders>
      <AppRouter />
    </AppProviders>
  </React.StrictMode>,
)
