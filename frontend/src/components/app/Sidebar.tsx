import { motion } from "framer-motion";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { NavLink, Link } from "react-router-dom";
import { NAV } from "../../app/nav";
import { HorizontalLogo, SidebarLogo } from "../../brand/Logo";
import { ease } from "../../lib/motion";
import { cn } from "../../lib/utils";
import { useAppStore } from "../../stores/appStore";
import { useProvider } from "../../hooks/useProvider";
import { Tooltip } from "../ui/tooltip";

export function NavList({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  return (
    <nav aria-label="Primary" className="flex flex-col gap-1 px-3">
      {NAV.map((item, i) => {
        const Icon = item.icon;
        const link = (
          <NavLink
            to={item.to}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                "group relative flex h-11 items-center gap-3 rounded-md px-3 text-[13.5px] transition-colors duration-200",
                isActive ? "bg-gold/10 text-gold" : "text-mute hover:bg-ivory/5 hover:text-ivory",
                collapsed && "justify-center px-0",
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <motion.span
                    layoutId={collapsed ? "nav-active-c" : "nav-active"}
                    className="absolute inset-y-2 left-0 w-[3px] rounded-r bg-gradient-to-b from-gold-pale to-gold-muted shadow-[0_0_12px_rgba(201,169,110,0.6)]"
                    transition={{ duration: 0.4, ease }}
                  />
                )}
                <Icon size={18} strokeWidth={1.6} className="shrink-0 transition-transform duration-300 group-hover:scale-110" />
                {!collapsed && <span className="truncate">{item.label}</span>}
                {!collapsed && i === 0 && null}
              </>
            )}
          </NavLink>
        );
        return collapsed ? (
          <Tooltip key={item.to} content={item.label} side="right">
            {link}
          </Tooltip>
        ) : (
          <div key={item.to}>{link}</div>
        );
      })}
    </nav>
  );
}

function SourceCard({ collapsed }: { collapsed: boolean }) {
  const { kind, environment } = useProvider();
  const meta =
    kind === "live"
      ? { dot: "bg-success", title: "Live backend", body: `Environment: ${environment}` }
      : kind === "demo"
        ? { dot: "bg-gold", title: "Demo data", body: "Simulated. No live infrastructure." }
        : { dot: "bg-mute", title: "Not connected", body: `No backend for ${environment}.` };
  if (collapsed) {
    return (
      <Tooltip content={`${meta.title}: ${meta.body}`} side="right">
        <Link to="/settings" aria-label={`${meta.title}. Open connection settings`} className="mx-auto grid h-10 w-10 place-items-center rounded-md border border-line hover:border-gold/40">
          <span className={cn("h-2.5 w-2.5 rounded-full", meta.dot)} />
        </Link>
      </Tooltip>
    );
  }
  return (
    <Link to="/settings" className="mx-3 block rounded-md border border-line bg-deep p-3 transition-colors hover:border-gold/40">
      <p className="flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-label text-ivory">
        <span className={cn("h-2 w-2 rounded-full", meta.dot)} /> {meta.title}
      </p>
      <p className="mt-1.5 text-[11.5px] leading-snug text-mute">{meta.body}</p>
    </Link>
  );
}

export function Sidebar() {
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const toggle = useAppStore((s) => s.toggleSidebar);
  return (
    <motion.aside
      initial={false}
      animate={{ width: collapsed ? 76 : 264 }}
      transition={{ duration: 0.38, ease }}
      className="relative z-30 hidden h-screen shrink-0 flex-col border-r border-line bg-deep lg:flex"
    >
      <div className={cn("flex h-[72px] shrink-0 items-center border-b border-line", collapsed ? "justify-center" : "px-6")}>
        <Link to="/" aria-label="OpsPilot AI website">
          {collapsed ? <SidebarLogo size={40} /> : <HorizontalLogo height={26} />}
        </Link>
      </div>
      <div className="flex-1 overflow-y-auto py-5">
        <NavList collapsed={collapsed} />
      </div>
      <div className="space-y-3 pb-4">
        <SourceCard collapsed={collapsed} />
        <div className={cn("flex px-3", collapsed && "justify-center")}>
          <Tooltip content={collapsed ? "Expand sidebar" : "Collapse sidebar"} side="right">
            <button
              onClick={toggle}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              className="flex h-9 items-center gap-2 rounded-md px-3 font-mono text-[10.5px] uppercase tracking-label text-mute transition-colors hover:bg-ivory/5 hover:text-ivory"
            >
              {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
              {!collapsed && "Collapse"}
            </button>
          </Tooltip>
        </div>
      </div>
    </motion.aside>
  );
}
