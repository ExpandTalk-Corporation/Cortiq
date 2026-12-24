import { lazy, Suspense, type ReactNode } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { AuthProvider } from "@/hooks/useAuth";
import { SiteCookieBanner } from "@/components/SiteCookieBanner";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ClientOnly } from "@/components/ClientOnly";
import Index from "./pages/Index";
import CMP from "./pages/CMP";
import Features from "./pages/Features";
import FeaturesAI from "./pages/FeaturesAI";
import FeaturesAnalytics from "./pages/FeaturesAnalytics";
import FeaturesCyber from "./pages/FeaturesCyber";
import Pricing from "./pages/Pricing";
import Contact from "./pages/Contact";
import ApiDocs from "./pages/ApiDocs";
import TrackingCheckLanding from "./pages/TrackingCheckLanding";
import GtmAudit from "./pages/GtmAudit";
import Markets from "./pages/Markets";
import CookieConsentChecker from "./pages/CookieConsentChecker";
import WebsiteMigrationCheck from "./pages/WebsiteMigrationCheck";
import NotFound from "./pages/NotFound";
import ProtectedRoute from "./components/ProtectedRoute";
import ContentPage from "./components/ContentPage";
import { CONTENT_PAGES } from "./content/pages";

// Pages that are never prerendered load on demand, so a visitor to a marketing page does not download the dashboard.
// Prerendered pages must stay static imports: a lazy one would break hydration.
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Installation = lazy(() => import("./pages/Installation"));
const Auth = lazy(() => import("./pages/Auth"));
const GSCCallbackPage = lazy(() => import("./pages/auth/GSCCallbackPage"));
const GoogleAdsCallbackPage = lazy(() => import("./pages/auth/GoogleAdsCallbackPage"));
const Navigation = lazy(() => import("./pages/Navigation"));
const TrackingCheck = lazy(() => import("./pages/TrackingCheck"));
const TrackingCheckRun = lazy(() => import("./pages/TrackingCheckRun"));
const TrackingCheckShared = lazy(() => import("./pages/TrackingCheckShared"));

const AppPage = ({ children }: { children: ReactNode }) => (
  <Suspense fallback={<div className="flex min-h-screen items-center justify-center text-muted-foreground" role="status">Loading…</div>}>
    {children}
  </Suspense>
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Treat data as fresh for 60s so alt-tabbing back to the dashboard does not
      // fire a wave of refetches against Supabase. Individual hooks can override.
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

const App = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
        <AuthProvider>
          <TooltipProvider>
          {/* Global client-only widgets. Gated behind ClientOnly so they emit no
              DOM during hydration — the prerendered SSG HTML contains none of
              these, and rendering them here would break hydration (React #418/#423). */}
          <ClientOnly>
            <Toaster />
            <Sonner />
            <SiteCookieBanner />
          </ClientOnly>
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<Index />} />
              <Route path="/cmp" element={<CMP />} />
              <Route path="/features" element={<Features />} />
              <Route path="/features/ai" element={<FeaturesAI />} />
              <Route path="/features/analytics" element={<FeaturesAnalytics />} />
              <Route path="/features/cyber" element={<FeaturesCyber />} />
              {/* Merged into /features/ai/ — Apache 301s this path; this covers client-side navigation. */}
              <Route path="/bot-intelligence" element={<Navigate to="/features/ai/" replace />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/api" element={<ApiDocs />} />
              <Route path="/contact" element={<Contact />} />
              {CONTENT_PAGES.map((page) => (
                <Route key={page.path} path={page.path} element={<ContentPage page={page} />} />
              ))}
              <Route path="/auth" element={<AppPage><Auth /></AppPage>} />
              <Route path="/auth/gsc-callback" element={<AppPage><GSCCallbackPage /></AppPage>} />
              <Route path="/auth/google-ads-callback" element={<AppPage><GoogleAdsCallbackPage /></AppPage>} />
              <Route path="/dashboard" element={
                <ProtectedRoute>
                  <AppPage><Dashboard /></AppPage>
                </ProtectedRoute>
              } />
              <Route path="/navigation" element={
                <ProtectedRoute>
                  <AppPage><Navigation /></AppPage>
                </ProtectedRoute>
              } />
              <Route path="/installation" element={
                <ProtectedRoute>
                  <AppPage><Installation /></AppPage>
                </ProtectedRoute>
              } />
              <Route path="/tracking-check" element={<TrackingCheckLanding />} />
              <Route path="/cookie-consent-checker" element={<CookieConsentChecker />} />
              <Route path="/gtm-audit" element={<GtmAudit />} />
              <Route path="/markets" element={<Markets />} />
              <Route path="/website-migration-check" element={<WebsiteMigrationCheck />} />
              <Route path="/tracking-check/new" element={
                <ProtectedRoute>
                  <AppPage><TrackingCheck /></AppPage>
                </ProtectedRoute>
              } />
              <Route path="/tracking-check/r/:token" element={<AppPage><TrackingCheckShared /></AppPage>} />
              <Route path="/tracking-check/:runId" element={
                <ProtectedRoute>
                  <AppPage><TrackingCheckRun /></AppPage>
                </ProtectedRoute>
              } />
              {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
              <Route path="*" element={<NotFound />} />
            </Routes>
          </BrowserRouter>
          </TooltipProvider>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
