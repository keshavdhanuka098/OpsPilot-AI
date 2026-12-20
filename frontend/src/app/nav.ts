import { BarChart3, Bot, Library, LayoutDashboard, Network, Orbit, ScanSearch, Settings, ShieldCheck, type LucideIcon } from "lucide-react";

export type NavItem = { to: string; label: string; icon: LucideIcon; keywords: string };

export const NAV: NavItem[] = [
  { to: "/command-centre", label: "Command Centre", icon: LayoutDashboard, keywords: "dashboard overview home" },
  { to: "/incidents", label: "Incident Investigation", icon: ScanSearch, keywords: "evidence root cause hypotheses" },
  { to: "/dependencies", label: "Dependency Intelligence", icon: Network, keywords: "graph services topology blast radius" },
  { to: "/recovery", label: "Recovery Simulator", icon: Orbit, keywords: "strategies simulate approval execute" },
  { to: "/prevention", label: "Prevention Mode", icon: ShieldCheck, keywords: "prevent resilience single point of failure disaster rehearsal what-if weaknesses scenarios digital twin" },
  { to: "/agents", label: "Agent Control Room", icon: Bot, keywords: "agents workflow trace orchestration" },
  { to: "/memory", label: "Incident Memory", icon: Library, keywords: "history similar past incidents" },
  { to: "/reports", label: "Reports & Analytics", icon: BarChart3, keywords: "metrics mttr export charts" },
  { to: "/settings", label: "Settings", icon: Settings, keywords: "connection data source preferences" },
];
