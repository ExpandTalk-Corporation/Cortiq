import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { SiteCookieBanner } from "@/components/SiteCookieBanner";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ClientOnly } from "@/components/ClientOnly";
import { PageLoading, prerenderedPage } from "@/lib/prerenderedPage";
import NotFound from "./pages/NotFound";
import ProtectedRoute from "./components/ProtectedRoute";
import { CONTENT_ROUTES } from "./content/routes";

// Every page is its own file, so a visitor downloads only the page they open.
// Prerendered pages use prerenderedPage(), never lazy(): src/main.tsx loads their file before it hydrates.
const Index = prerenderedPage("/", async () => (await import("./pages/Index")).default);
const CMP = prerenderedPage("/cmp/", async () => (await import("./pages/CMP")).default);
const Features = prerenderedPage("/features/", async () => (await import("./pages/Features")).default);
const FeaturesAI = prerenderedPage("/features/ai/", async () => (await import("./pages/FeaturesAI")).default);
const FeaturesAnalytics = prerenderedPage("/features/analytics/", async () => (await import("./pages/FeaturesAnalytics")).default);
const FeaturesCyber = prerenderedPage("/features/cyber/", async () => (await import("./pages/FeaturesCyber")).default);
const Pricing = prerenderedPage("/pricing/", async () => (await import("./pages/Pricing")).default);
const Contact = prerenderedPage("/contact/", async () => (await import("./pages/Contact")).default);
const ApiDocs = prerenderedPage("/api/", async () => (await import("./pages/ApiDocs")).default);
const TrackingCheckLanding = prerenderedPage("/tracking-check/", async () => (await import("./pages/TrackingCheckLanding")).default);
const GtmAudit = prerenderedPage("/gtm-audit/", async () => (await import("./pages/GtmAudit")).default);
const Markets = prerenderedPage("/markets/", async () => (await import("./pages/Markets")).default);
const CookieConsentChecker = prerenderedPage("/cookie-consent-checker/", async () => (await import("./pages/CookieConsentChecker")).default);
const WebsiteMigrationCheck = prerenderedPage("/website-migration-check/", async () => (await import("./pages/WebsiteMigrationCheck")).default);

// Pages that are never prerendered.
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Installation = lazy(() => import("./pages/Installation"));
const Auth = lazy(() => import("./pages/Auth"));
const GSCCallbackPage = lazy(() => import("./pages/auth/GSCCallbackPage"));
const GoogleAdsCallbackPage = lazy(() => import("./pages/auth/GoogleAdsCallbackPage"));
const Navigation = lazy(() => import("./pages/Navigation"));
const TrackingCheck = lazy(() => import("./pages/TrackingCheck"));
const TrackingCheckRun = lazy(() => import("./pages/TrackingCheckRun"));
const TrackingCheckShared = lazy(() => import("./pages/TrackingCheckShared"));

const Toasters = lazy(() => import("./components/Toasters"));

const AppPage = ({ children }: { children: ReactNode }) => {
  const { start } = useAuth();
  useEffect(start, [start]);
  return <Suspense fallback={<PageLoading />}>{children}</Suspense>;
};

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
            <Suspense fallback={null}><Toasters /></Suspense>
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
              {CONTENT_ROUTES.map((page) => (
                <Route key={page.path} path={page.path} element={<page.Page />} />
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
