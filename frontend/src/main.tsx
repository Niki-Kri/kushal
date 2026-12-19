import { QueryClientProvider } from '@tanstack/react-query'
import { createQueryClient } from './utils/queryClient'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './contexts/AuthProvider'
import './index.css'
import App from './App.tsx'
import { restoreDisplay } from './utils/display'

restoreDisplay()

const queryClient = createQueryClient()
const rootUrl = `${window.location.origin}/`
const managedLogin = {
  callbackUrl: rootUrl,
  logoutUrl: rootUrl,
  scopes: ['openid', 'email', 'profile'],
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider settings={managedLogin}>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
