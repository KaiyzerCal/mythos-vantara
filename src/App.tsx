import { lazy, Suspense, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { ClickToExpand } from "@/components/ClickToExpand";
import { Toaster as SonnerToaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider, useTheme } from "next-themes";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { usePageVisits } from "@/hooks/usePageVisits";
import { AppDataProvider } from "@/contexts/AppDataContext";
import { VoiceProvider, useVoice } from "@/contexts/VoiceContext";
import AppSidebar from "@/components/AppSidebar";
import { CommandPalette, useCommandPalette } from "@/components/CommandPalette";
import RankCeremony from "@/components/RankCeremony";
import RewardLayer from "@/components/RewardLayer";
import { Loader2 } from "lucide-react";
import { useMavisNotifications } from "@/hooks/useMavisNotifications";
import { ErrorBoundary } from "@/components/ErrorBoundary";


function PageSearch() {
  const { open, setOpen } = useCommandPalette();
  return <CommandPalette open={open} onOpenChange={setOpen} />;
}

/** Sync browser chrome color + ensure <html> has the correct class on every theme change. */
function ThemeColorSync(): null {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const isDark = resolvedTheme !== "light";
    const color = isDark ? "#0a0d1f" : "#f5f5f7";
    // Update theme-color metas (media-query specific ones in index.html)
    const darkMeta = document.querySelector('meta[name="theme-color"][media*="dark"]') as HTMLMetaElement | null;
    const lightMeta = document.querySelector('meta[name="theme-color"][media*="light"]') as HTMLMetaElement | null;
    if (darkMeta) darkMeta.content = isDark ? color : "#0a0d1f";
    if (lightMeta) lightMeta.content = isDark ? "#ffffff" : color;
    // Belt-and-suspenders: ensure html class is in sync (next-themes handles this, but needed for Android WebView)
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.classList.toggle("light", !isDark);
  }, [resolvedTheme]);
  return null;
}

// The floating control pulls in the chat service, action schemas (zod) and the system prompt (~300 KB). It is not needed to
// paint the first screen, so it loads after it.
const MavisPageControl = lazy(() => import("@/components/MavisPageControl").then(m => ({ default: m.MavisPageControl })));

// Pages — lazy-loaded for code splitting
const AuthPage = lazy(() => import("@/pages/UtilityPages").then(m => ({ default: m.AuthPage })));
const OAuthConsent = lazy(() => import("@/pages/OAuthConsent"));
const NotFound = lazy(() => import("@/pages/UtilityPages").then(m => ({ default: m.NotFound })));
const SettingsPage = lazy(() => import("@/pages/UtilityPages").then(m => ({ default: m.SettingsPage })));
const Dashboard = lazy(() => import("@/pages/Dashboard"));
const CharacterPage = lazy(() => import("@/pages/CharacterPage"));
const MavisChat = lazy(() => import("@/pages/MavisChat"));
const QuestsPage = lazy(() => import("@/pages/FeaturePages").then(m => ({ default: m.QuestsPage })));
const CouncilsPage = lazy(() => import("@/pages/FeaturePages").then(m => ({ default: m.CouncilsPage })));
const EnergyPage = lazy(() => import("@/pages/FeaturePages").then(m => ({ default: m.EnergyPage })));
const JournalPage = lazy(() => import("@/pages/ContentPages").then(m => ({ default: m.JournalPage })));
const VaultCodexPage = lazy(() => import("@/pages/ContentPages").then(m => ({ default: m.VaultCodexPage })));
const SkillsPage = lazy(() => import("@/pages/ContentPages").then(m => ({ default: m.SkillsPage })));
const InventoryPage = lazy(() => import("@/pages/ContentPages").then(m => ({ default: m.InventoryPage })));
const DomainPage = lazy(() => import("@/pages/ContentPages").then(m => ({ default: m.DomainPage })));
const FormsPage = lazy(() => import("@/pages/FormsPage"));
const BpmPage = lazy(() => import("@/pages/BpmPage"));
const RankingsPage = lazy(() => import("@/pages/RankingsPage"));
const TowerPage = lazy(() => import("@/pages/TowerPage"));
const ReceiptsPage = lazy(() => import("@/pages/ReceiptsPage"));
const QuickLogPage = lazy(() => import("@/pages/QuickLogPage"));
const ConnectionsPage = lazy(() => import("@/pages/ConnectionsPage"));
const AlliesPage = lazy(() => import("@/pages/AlliesAndStore").then(m => ({ default: m.AlliesPage })));
const StorePage = lazy(() => import("@/pages/AlliesAndStore").then(m => ({ default: m.StorePage })));
const ScouterPage = lazy(() => import("@/pages/ScouterPage"));
const ActivityLogPage = lazy(() => import("@/pages/ActivityLogPage"));
const PersonasPage = lazy(() => import("@/pages/PersonasPage"));
const PersonaRelationshipsPage = lazy(() => import("@/pages/PersonaRelationshipsPage"));
const Inbox = lazy(() => import("@/pages/Inbox"));
const AutonomyPage = lazy(() => import("@/pages/AutonomyPage"));
const CouncilBoard = lazy(() => import("@/pages/CouncilBoard"));
const KnowledgeGraph = lazy(() => import("@/pages/KnowledgeGraph"));
const ContactsPage = lazy(() => import("@/pages/ContactsPage").then(m => ({ default: m.ContactsPage })));
const IntelligencePage = lazy(() => import("@/pages/IntelligencePage"));
const PhoneCallsPage = lazy(() => import("@/pages/PhoneCallsPage"));
const ReceptionistPage = lazy(() => import("@/pages/ReceptionistPage"));
const SMSPage = lazy(() => import("@/pages/SMSPage"));
const AnalyticsPage = lazy(() => import("@/pages/AnalyticsPage").then(m => ({ default: m.AnalyticsPage })));
const ContentStationPage = lazy(() => import("@/pages/ContentStationPage").then(m => ({ default: m.ContentStationPage })));
const HealthPage = lazy(() => import("@/pages/HealthPage").then(m => ({ default: m.HealthPage })));
const FinancePage = lazy(() => import("@/pages/FinancePage").then(m => ({ default: m.FinancePage })));
const CalendarPage = lazy(() => import("@/pages/CalendarPage").then(m => ({ default: m.CalendarPage })));
const GoalsPage = lazy(() => import("@/pages/GoalsPage").then(m => ({ default: m.GoalsPage })));
const MemoryPage = lazy(() => import("@/pages/MemoryPage"));
const PlaybooksPage = lazy(() => import("@/pages/PlaybooksPage").then(m => ({ default: m.PlaybooksPage })));
const StandingOrderTemplatesPage = lazy(() => import("@/pages/StandingOrderTemplatesPage").then(m => ({ default: m.StandingOrderTemplatesPage })));
const StudyPage = lazy(() => import("@/pages/StudyPage").then(m => ({ default: m.StudyPage })));
const TimeTrackingPage = lazy(() => import("@/pages/TimeTrackingPage").then(m => ({ default: m.TimeTrackingPage })));
const MeetingNotesPage = lazy(() => import("@/pages/MeetingNotesPage").then(m => ({ default: m.MeetingNotesPage })));
const ReadwisePage = lazy(() => import("@/pages/ReadwisePage").then(m => ({ default: m.ReadwisePage })));
const SocialAnalyticsPage = lazy(() => import("@/pages/SocialAnalyticsPage").then(m => ({ default: m.SocialAnalyticsPage })));
const EmailPage = lazy(() => import("@/pages/EmailPage").then(m => ({ default: m.EmailPage })));
const LeadGenPage = lazy(() => import("@/pages/LeadGenPage"));
const CompetitorIntelPage = lazy(() => import("@/pages/CompetitorIntelPage"));
const ApiKeysPage = lazy(() => import("@/pages/ApiKeysPage"));
const GatesPage = lazy(() => import("@/pages/GatesPage"));
const StoryPage = lazy(() => import("@/pages/StoryPage"));
const SystemPage = lazy(() => import("@/pages/SystemPage"));
const WebhookConfigPage = lazy(() => import("@/pages/WebhookConfigPage").then(m => ({ default: m.WebhookConfigPage })));
const IntegrationsPage = lazy(() => import("@/pages/IntegrationsPage").then(m => ({ default: m.IntegrationsPage })));
const ExportPage = lazy(() => import("@/pages/ExportPage").then(m => ({ default: m.ExportPage })));
const PlanBoard = lazy(() => import("@/pages/PlanBoard"));
const WebsiteBuilderPage = lazy(() => import("@/pages/WebsiteBuilderPage"));
const WidgetBuilderPage = lazy(() => import("@/pages/WidgetBuilderPage"));
const VideoEditorPage = lazy(() => import("@/pages/VideoEditorPage"));
const AvatarStudioPage = lazy(() => import("@/pages/AvatarStudioPage").then(m => ({ default: m.AvatarStudioPage })));
const ProductionIntelligence = lazy(() => import("@/pages/ProductionIntelligence"));
const DesignStudio = lazy(() => import("@/pages/DesignStudio"));
const AchievementsPage = lazy(() => import("@/pages/AchievementsPage").then(m => ({ default: m.AchievementsPage })));
const ForecastPage = lazy(() => import("@/pages/ForecastPage").then(m => ({ default: m.ForecastPage })));
const NotificationsPage = lazy(() => import("@/pages/NotificationsPage").then(m => ({ default: m.NotificationsPage })));
const StripeManagementPage = lazy(() => import("@/pages/StripeManagementPage").then(m => ({ default: m.StripeManagementPage })));
const WorkflowsPage = lazy(() => import("@/pages/WorkflowsPage").then(m => ({ default: m.WorkflowsPage })));
const ImportPage = lazy(() => import("@/pages/ImportPage").then(m => ({ default: m.ImportPage })));
const AgentDashboardPage = lazy(() => import("@/pages/AgentDashboardPage").then(m => ({ default: m.AgentDashboardPage })));
const SystemSettingsPage = lazy(() => import("@/pages/SystemSettingsPage").then(m => ({ default: m.SystemSettingsPage })));
const WorldPage = lazy(() => import("@/pages/WorldPage"));
const WorldMonitorPage = lazy(() => import("@/pages/WorldMonitorPage"));
const VoiceLabPage = lazy(() => import("@/pages/VoiceLabPage"));
const AgentReachPage = lazy(() => import("@/pages/AgentReachPage"));
const StockAnalysisPage = lazy(() => import("@/pages/StockAnalysisPage"));
const PromptVaultPage = lazy(() => import("@/pages/PromptVaultPage"));
const AgencyPage = lazy(() => import("@/pages/AgencyPage"));
const ProvidersPage = lazy(() => import("@/pages/ProvidersPage"));
const NotebookPage = lazy(() => import("@/pages/NotebookPage"));
const AirtablePage = lazy(() => import("@/pages/AirtablePage"));
const CampaignsPage = lazy(() => import("@/pages/CampaignsPage").then(m => ({ default: m.CampaignsPage })));
const GalleryPage = lazy(() => import("@/pages/GalleryPage").then(m => ({ default: m.GalleryPage })));
const BehavioralModelPage = lazy(() => import("@/pages/BehavioralModelPage").then(m => ({ default: m.BehavioralModelPage })));
const MyAgents = lazy(() => import("@/pages/MyAgents"));
const RSSReaderPage = lazy(() => import("@/pages/RSSReaderPage").then(m => ({ default: m.RSSReaderPage })));
const SystemHealthPage = lazy(() => import("@/pages/SystemHealthPage").then(m => ({ default: m.SystemHealthPage })));
const CapabilitiesHubPage = lazy(() => import("@/pages/CapabilitiesHubPage").then(m => ({ default: m.CapabilitiesHubPage })));
const WpcomCallbackPage = lazy(() => import("@/pages/WpcomCallbackPage"));
const CodeStudioPage = lazy(() => import("@/pages/CodeStudioPage"));
const AgentConsolePage = lazy(() => import("@/pages/AgentConsolePage"));
const SelfEvolvePage = lazy(() => import("@/pages/SelfEvolvePage"));
// Public demo — no auth required
const MavisDemo = lazy(() => import("@/pages/MavisDemo"));

const queryClient = new QueryClient();

const Spinner = (
  <div className="flex items-center justify-center h-full min-h-screen">
    <Loader2 className="animate-spin text-primary" size={24} />
  </div>
);

function AppContent() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const { toggleVoice } = useVoice();
  useMavisNotifications();
  usePageVisits(user?.id);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === "V") {
        e.preventDefault();
        toggleVoice();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [toggleVoice]);


  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <Loader2 className="animate-spin text-primary mx-auto mb-3" size={32} />
          <p className="text-xs font-mono text-muted-foreground">Initializing VANTARA.EXE...</p>
        </div>
      </div>
    );
  }

  if (!user) return (
    <ErrorBoundary key={location.pathname} boundary={`route:${location.pathname}`}>
      <Suspense fallback={Spinner}>
        <Routes>
          <Route path="/.lovable/oauth/consent" element={<OAuthConsent />} />
          <Route path="*" element={<AuthPage />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );

  return (
    <AppDataProvider>
      <div className="h-dvh flex overflow-hidden bg-background">
        <AppSidebar />
        <PageSearch />
        <RankCeremony />
        <RewardLayer />

        <main className="flex-1 min-w-0 h-full flex flex-col [[data-nav-closed]_&]:pt-12">
          <div className={`flex-1 min-h-0 ${["/mavis", "/mavis-ui", "/demo", "/factory", "/world-monitor", "/voice-lab", "/prompt-vault", "/agency", "/notebook", "/code-studio", "/agent-console"].includes(location.pathname) ? "overflow-hidden" : "overflow-y-auto p-5"}`}>
          {/* Keyed by pathname so navigating to a different page after a crash
              remounts a fresh boundary instead of staying stuck on the fallback —
              the sidebar/nav shell (siblings of this <main>) is unaffected either way. */}
          <ErrorBoundary key={location.pathname} boundary={`route:${location.pathname}`}>
          <Suspense fallback={Spinner}>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/.lovable/oauth/consent" element={<OAuthConsent />} />
              <Route path="/index" element={<Dashboard />} />
              <Route path="/character" element={<CharacterPage />} />
              <Route path="/mavis-ui" element={<MavisDemo />} />
              <Route path="/demo" element={<MavisDemo />} />
              <Route path="/mavis" element={<MavisChat />} />
              <Route path="/quests" element={<QuestsPage />} />
              <Route path="/gates" element={<GatesPage />} />
              <Route path="/story" element={<StoryPage />} />
              <Route path="/system" element={<SystemPage />} />

              <Route path="/councils" element={<CouncilsPage />} />
              <Route path="/forms" element={<FormsPage />} />
              <Route path="/energy" element={<EnergyPage />} />
              <Route path="/skills" element={<SkillsPage />} />
              <Route path="/inventory" element={<InventoryPage />} />
              <Route path="/domain" element={<DomainPage />} />
              <Route path="/journal" element={<JournalPage />} />
              <Route path="/vault" element={<VaultCodexPage />} />
              <Route path="/rankings" element={<RankingsPage />} />
              <Route path="/tower" element={<TowerPage />} />
              <Route path="/allies" element={<AlliesPage />} />
              <Route path="/receipts" element={<ReceiptsPage />} />
              <Route path="/log" element={<QuickLogPage />} />
              <Route path="/connections" element={<ConnectionsPage />} />
              <Route path="/scouter" element={<ScouterPage />} />
              <Route path="/factory" element={<WorldPage />} />
              <Route path="/world-monitor" element={<WorldMonitorPage />} />
              <Route path="/voice-lab" element={<VoiceLabPage />} />
              <Route path="/reach" element={<AgentReachPage />} />
              <Route path="/bpm" element={<BpmPage />} />
              <Route path="/store" element={<StorePage />} />
              <Route path="/activity" element={<ActivityLogPage />} />
              <Route path="/personas" element={<PersonasPage />} />
              <Route path="/persona-relationships" element={<PersonaRelationshipsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/inbox" element={<Inbox />} />
              <Route path="/autonomy" element={<AutonomyPage />} />
              <Route path="/council-board" element={<CouncilBoard />} />
              <Route path="/knowledge" element={<KnowledgeGraph />} />
              <Route path="/contacts" element={<ContactsPage />} />
              <Route path="/intelligence" element={<IntelligencePage />} />
              <Route path="/phone" element={<PhoneCallsPage />} />
              <Route path="/receptionist" element={<ReceptionistPage />} />
              <Route path="/sms" element={<SMSPage />} />
              <Route path="/analytics" element={<AnalyticsPage />} />
              <Route path="/content-station" element={<ContentStationPage />} />
              <Route path="/health" element={<HealthPage />} />
              <Route path="/finance" element={<FinancePage />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/goals" element={<GoalsPage />} />
              <Route path="/memory" element={<MemoryPage />} />
              <Route path="/playbooks" element={<PlaybooksPage />} />
              <Route path="/so-templates" element={<StandingOrderTemplatesPage />} />
              <Route path="/study" element={<StudyPage />} />
              <Route path="/time" element={<TimeTrackingPage />} />
              <Route path="/meetings" element={<MeetingNotesPage />} />
              <Route path="/highlights" element={<ReadwisePage />} />
              <Route path="/social-analytics" element={<SocialAnalyticsPage />} />
              <Route path="/email" element={<EmailPage />} />
              <Route path="/leads" element={<LeadGenPage />} />
              <Route path="/competitors" element={<CompetitorIntelPage />} />
              <Route path="/api-keys" element={<ApiKeysPage />} />
              <Route path="/webhooks" element={<WebhookConfigPage />} />
              <Route path="/integrations" element={<IntegrationsPage />} />
              <Route path="/export" element={<ExportPage />} />
              <Route path="/plans" element={<PlanBoard />} />
              <Route path="/websites" element={<WebsiteBuilderPage />} />
              <Route path="/widgets" element={<WidgetBuilderPage />} />
              <Route path="/avatar-studio" element={<AvatarStudioPage />} />
              <Route path="/production-intel" element={<ProductionIntelligence />} />
              <Route path="/design-studio" element={<DesignStudio />} />
              <Route path="/achievements" element={<AchievementsPage />} />
              <Route path="/forecast" element={<ForecastPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/stripe" element={<StripeManagementPage />} />
              <Route path="/workflows" element={<WorkflowsPage />} />
              <Route path="/import" element={<ImportPage />} />
              <Route path="/creator" element={<VideoEditorPage />} />
              <Route path="/stock-analysis" element={<StockAnalysisPage />} />
              <Route path="/prompt-vault" element={<PromptVaultPage />} />
              <Route path="/agents" element={<AgentDashboardPage />} />
              <Route path="/agency" element={<AgencyPage />} />
              <Route path="/providers" element={<ProvidersPage />} />
              <Route path="/notebook" element={<NotebookPage />} />
              <Route path="/airtable" element={<AirtablePage />} />
              <Route path="/campaigns" element={<CampaignsPage />} />
              <Route path="/gallery" element={<GalleryPage />} />
              <Route path="/system-settings" element={<SystemSettingsPage />} />
              <Route path="/system-health" element={<SystemHealthPage />} />
              <Route path="/capabilities" element={<CapabilitiesHubPage />} />
              <Route path="/behavioral-model" element={<BehavioralModelPage />} />
              <Route path="/my-agents" element={<MyAgents />} />
              <Route path="/rss-reader" element={<RSSReaderPage />} />
              <Route path="/wpcom-callback" element={<WpcomCallbackPage />} />
              <Route path="/code-studio" element={<CodeStudioPage />} />
              <Route path="/agent-console" element={<AgentConsolePage />} />
              <Route path="/self-evolve" element={<SelfEvolvePage />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          </ErrorBoundary>
          </div>
        </main>
        <Suspense fallback={null}><MavisPageControl /></Suspense>
      </div>
    </AppDataProvider>
  );
}

const App = () => (
  <ErrorBoundary boundary="app-root">
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false} storageKey="vantara-theme">
        <TooltipProvider>
          <ThemeColorSync />
          <Toaster />
          <SonnerToaster position="bottom-right" theme="dark" />
          <ClickToExpand />
          <BrowserRouter>
            <AuthProvider>
              <VoiceProvider>
                <AppContent />
              </VoiceProvider>
            </AuthProvider>
          </BrowserRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
