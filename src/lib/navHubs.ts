// Every page in the app, grouped into the eight hubs the side menu shows. A new page goes in one hub here.
import { Activity, Archive, BarChart2, Bell, BookLock, BookMarked, BookOpen, Bot, Brain, BrainCircuit, Building2, Calendar, CheckSquare, Clapperboard, Clock, Code2, Cpu, CreditCard, Crosshair, Database, Dna, DollarSign, DoorOpen, Factory, Flame, Gauge, Globe, GraduationCap, Heart, HeartPulse, Inbox, Kanban, Key, KeyRound, LayoutDashboard, LayoutGrid, LayoutTemplate, Library, Mail, Medal, MessageSquare, Mic, Network, Package, Palette, Phone, PhoneCall, Radio, Receipt, Repeat2, Rss, Settings, Shield, Shield as ShieldIcon, ShoppingBag, SlidersHorizontal, Sparkles, Stethoscope, Cpu as SystemIcon, Target, Terminal, TowerControl, TrendingUp, Trophy, Upload, User, UserCheck, Users2 as UserGroup, UserSquare2, Users, Users2, Video, Wand2, Webhook, Workflow, Zap, type LucideIcon } from "lucide-react";

export interface NavPage { to: string; icon: LucideIcon; label: string }
export interface Hub { id: string; label: string; icon: LucideIcon; pages: NavPage[] }

export const HUBS: Hub[] = [
  { id: "today", label: "Today", icon: LayoutDashboard, pages: [
    { to: "/", icon: LayoutDashboard, label: "Dashboard" },
    { to: "/system", icon: SystemIcon, label: "The System" },
    { to: "/log", icon: Zap, label: "Quick log" },
    { to: "/calendar", icon: Calendar, label: "Calendar" },
    { to: "/inbox", icon: Inbox, label: "Inbox" },
    { to: "/notifications", icon: Bell, label: "Notifications" },
    { to: "/forecast", icon: Gauge, label: "Forecast" },
  ] },
  { id: "character", label: "Character", icon: User, pages: [
    { to: "/character", icon: User, label: "Character" },
    { to: "/skills", icon: Sparkles, label: "Skills" },
    { to: "/inventory", icon: Package, label: "Inventory" },
    { to: "/achievements", icon: Trophy, label: "Achievements" },
    { to: "/rankings", icon: Medal, label: "Rankings" },
    { to: "/store", icon: ShoppingBag, label: "Store" },
    { to: "/forms", icon: Flame, label: "Forms" },
    { to: "/domain", icon: Shield, label: "Domain Effects" },
    { to: "/scouter", icon: Shield, label: "Scouter" },
    { to: "/allies", icon: Users2, label: "Allies" },
    { to: "/behavioral-model", icon: Brain, label: "Behavioral Model" },
  ] },
  { id: "quests", label: "Quests", icon: Target, pages: [
    { to: "/quests", icon: Target, label: "Quests" },
    { to: "/gates", icon: DoorOpen, label: "Gates" },
    { to: "/goals", icon: Crosshair, label: "Goals" },
    { to: "/tower", icon: TowerControl, label: "Tower" },
    { to: "/plans", icon: Kanban, label: "Missions" },
    { to: "/activity", icon: CheckSquare, label: "Activity Log" },
  ] },
  { id: "mavis", label: "MAVIS", icon: Cpu, pages: [
    { to: "/mavis", icon: Cpu, label: "MAVIS" },
    { to: "/mavis-ui", icon: Sparkles, label: "MavisUI" },
    { to: "/agents", icon: BrainCircuit, label: "Agent Dashboard" },
    { to: "/my-agents", icon: Bot, label: "My Agents" },
    { to: "/agency", icon: Building2, label: "The Agency" },
    { to: "/personas", icon: HeartPulse, label: "Personas" },
    { to: "/persona-relationships", icon: HeartPulse, label: "Relationships" },
    { to: "/councils", icon: Users, label: "Councils" },
    { to: "/council-board", icon: LayoutGrid, label: "Council Board" },
    { to: "/autonomy", icon: Radio, label: "Autonomy" },
    { to: "/receipts", icon: Receipt, label: "Receipts" },
    { to: "/intelligence", icon: Brain, label: "Intelligence" },
    { to: "/memory", icon: Brain, label: "MAVIS Memory" },
    { to: "/voice-lab", icon: Mic, label: "Voice Lab" },
    { to: "/reach", icon: Globe, label: "Internet Agent" },
    { to: "/world-monitor", icon: Radio, label: "World Monitor" },
    { to: "/factory", icon: Factory, label: "Factory Floor" },
    { to: "/agent-console", icon: Terminal, label: "Agent Console" },
    { to: "/code-studio", icon: Code2, label: "Code Studio" },
    { to: "/self-evolve", icon: Dna, label: "Self-Evolution" },
    { to: "/capabilities", icon: Zap, label: "Capabilities Hub" },
    { to: "/prompt-vault", icon: Library, label: "Prompt Vault" },
    { to: "/playbooks", icon: BookOpen, label: "Playbooks" },
    { to: "/so-templates", icon: BookMarked, label: "SO Templates" },
  ] },
  { id: "mind", label: "Mind", icon: BookOpen, pages: [
    { to: "/journal", icon: BookOpen, label: "Journal" },
    { to: "/vault", icon: BookLock, label: "Vault Codex" },
    { to: "/knowledge", icon: Network, label: "Knowledge" },
    { to: "/notebook", icon: Library, label: "Open Notebook" },
    { to: "/study", icon: GraduationCap, label: "Study" },
    { to: "/highlights", icon: BookMarked, label: "Highlights" },
    { to: "/rss-reader", icon: Rss, label: "RSS Reader" },
  ] },
  { id: "life", label: "Life", icon: Heart, pages: [
    { to: "/health", icon: Heart, label: "Health" },
    { to: "/energy", icon: Zap, label: "Energy" },
    { to: "/bpm", icon: Activity, label: "BPM" },
    { to: "/finance", icon: DollarSign, label: "Finance" },
    { to: "/time", icon: Clock, label: "Time Tracker" },
    { to: "/stock-analysis", icon: TrendingUp, label: "Stock Analysis" },
  ] },
  { id: "work", label: "Work", icon: UserCheck, pages: [
    { to: "/email", icon: Mail, label: "Email" },
    { to: "/sms", icon: MessageSquare, label: "SMS & WhatsApp" },
    { to: "/phone", icon: Phone, label: "AI Phone Calls" },
    { to: "/receptionist", icon: PhoneCall, label: "AI Receptionist" },
    { to: "/contacts", icon: UserCheck, label: "Contacts" },
    { to: "/meetings", icon: Video, label: "Meetings" },
    { to: "/leads", icon: UserGroup, label: "Lead Generation" },
    { to: "/competitors", icon: ShieldIcon, label: "Competitor Intel" },
    { to: "/analytics", icon: BarChart2, label: "Analytics" },
    { to: "/social-analytics", icon: TrendingUp, label: "Social Analytics" },
    { to: "/content-station", icon: Repeat2, label: "Content Station" },
    { to: "/creator", icon: Clapperboard, label: "Content Creator" },
    { to: "/campaigns", icon: Zap, label: "Campaigns" },
    { to: "/avatar-studio", icon: UserSquare2, label: "Avatar Studio" },
    { to: "/gallery", icon: LayoutGrid, label: "Creative Gallery" },
    { to: "/production-intel", icon: Wand2, label: "Production Intel" },
    { to: "/websites", icon: Globe, label: "Website Builder" },
    { to: "/widgets", icon: LayoutTemplate, label: "Widgets" },
    { to: "/design-studio", icon: Palette, label: "Design Studio" },
    { to: "/workflows", icon: Workflow, label: "Workflows" },
    { to: "/airtable", icon: Database, label: "Airtable" },
    { to: "/stripe", icon: CreditCard, label: "Stripe" },
  ] },
  { id: "system", label: "System", icon: Settings, pages: [
    { to: "/connections", icon: Webhook, label: "Connections" },
    { to: "/settings", icon: Settings, label: "Settings" },
    { to: "/system-settings", icon: SlidersHorizontal, label: "System Settings" },
    { to: "/integrations", icon: KeyRound, label: "Integrations" },
    { to: "/api-keys", icon: Key, label: "API Keys" },
    { to: "/webhooks", icon: Webhook, label: "Webhooks" },
    { to: "/providers", icon: Cpu, label: "AI Providers" },
    { to: "/import", icon: Upload, label: "Import Data" },
    { to: "/export", icon: Archive, label: "Export Data" },
    { to: "/system-health", icon: Stethoscope, label: "System Health" },
  ] },
];

export const hubOf = (path: string): Hub | undefined =>
  HUBS.find((h) => h.pages.some((p) => p.to === path)) ?? (path === "/index" ? HUBS[0] : undefined);

/** The tabs shown for a hub: hidden ones drop out, except the page you are on. */
export const visiblePages = (hub: Hub, hidden: string[], path: string) =>
  hub.pages.filter((p) => p.to === path || !hidden.includes(p.to));

/** Where a hub opens: the tab last used there, else its first visible one. */
export const hubTarget = (hub: Hub, hidden: string[], last: string | null) => {
  const shown = visiblePages(hub, hidden, "");
  return (shown.find((p) => p.to === last) ?? shown[0] ?? hub.pages[0]).to;
};
