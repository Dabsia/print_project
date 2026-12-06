import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './auth/AuthContext'
import { RedirectIfSignedIn, RequireAuth } from './auth/RouteGuards'
import LoginPage from './pages/auth/LoginPage'
import SignUpPage from './pages/auth/SignUpPage'
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage'
import ResetPasswordPage from './pages/auth/ResetPasswordPage'
import DashboardPage from './pages/DashboardPage'
import UploadDocumentPage from './pages/UploadDoc'
import ConfigurePrintJobPage from './pages/ConfigurePrintJobPage'
import PrinterTerminalsPage from './pages/PrinterTerminalsPage'
import ConnectPage from './pages/ConnectPage'
import ScanPage from './pages/ScanPage'
import TerminalPage from './pages/terminal/TerminalPage'
import PrintHistoryPage from './pages/PrintHistoryPage'
import PrintJobDetailsPage from './pages/PrintJobDetailsPage'
import WalletPage from './pages/WalletPage'
import TopupCompletePage from './pages/TopupCompletePage'
import ProfilePage from './pages/ProfilePage'
import ChangePasswordPage from './pages/ChangePasswordPage'
import PrivacyPolicyPage from './pages/PrivacyPolicyPage'
import TermsOfServicePage from './pages/TermsOfServicePage'
import HelpPage from './pages/HelpPage'
import AboutUsPage from './pages/AboutUs'
import Home from './pages/Home'
import ScrollToTop from './components/ScrollToTop/ScrollToTop'
import DialogProvider from './components/ui/DialogProvider'

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <DialogProvider>
          <ScrollToTop />
          <Routes>
            <Route path="/" element={<Home />} />

            {/* Signed-in only */}
            <Route element={<RequireAuth />}>
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/upload-doc" element={<UploadDocumentPage />} />
              <Route path="/configure-print" element={<ConfigurePrintJobPage />} />
              <Route path="/printer-terminals" element={<PrinterTerminalsPage />} />
              <Route path="/scan" element={<ScanPage />} />
              <Route path="/connect" element={<ConnectPage />} />
              <Route path="/print-history" element={<PrintHistoryPage />} />
              <Route path="/print-job-details/:id" element={<PrintJobDetailsPage />} />
              <Route path="/print-job-details" element={<Navigate to="/print-history" replace />} />
              <Route path="/wallet" element={<WalletPage />} />
              <Route path="/wallet/topup-complete" element={<TopupCompletePage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/change-password" element={<ChangePasswordPage />} />
            </Route>

            {/* Signed-out only */}
            <Route element={<RedirectIfSignedIn />}>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/signup" element={<SignUpPage />} />
            </Route>

            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
            <Route path="/terms-of-service" element={<TermsOfServicePage />} />
            <Route path="/help" element={<HelpPage />} />
            <Route path="/about" element={<AboutUsPage />} />

            {/* The printer's own touchscreen. Signs in with the printer's key, never as a student. */}
            <Route path="/terminal" element={<TerminalPage />} />
          </Routes>
        </DialogProvider>
      </AuthProvider>
    </BrowserRouter>
  )
}
