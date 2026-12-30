import { TopBarSlot } from "./TopBar";
import { t, label } from "../lib/i18n/core";
import { usePageTitle, useTitleBadge } from "../lib/documentTitle";
import { parentOf, useBack } from "../lib/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { PageHeader } from "./ui";
import { RouteBoundary } from "./RouteBoundary";
import clsx from "clsx";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  BookOpen,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  PlusCircle,
  Activity,
  AlertCircle,
  Compass,
  Settings,
  Server,
  Menu,
  X,
  LogOut,
  CopyCheck,
  Eraser,
  Download,
  FileUp,
  UserRound,
  Inbox,
  BellRing,
  Pause,
  Smartphone,
} from "lucide-react";
import { api } from "../api/client";
import { useAuthStatus, useHealth, usePendingRequests, useQueue, useUpdatesUnseen } from "../api/queries";
import { useAccount, type Perm } from "../lib/account";
import { OfflineBanner, useOfflineReady } from "./OnDevice";
import { isStandalone } from "../pages/reader/fullscreen";
import { useReachable } from "../lib/offline/connection";
import { saving as stillSaving, useSavedChapters, useSaveQueue } from "../lib/offline/store";
// saves the next chapters of what you're reading when the app opens, when turned on
import "../lib/offline/autoSave";

import { useUIMode } from "../lib/uiPreferences";
import { useToast } from "../lib/toast";

type Section = "library" | "manage" | "admin";
type NavItem = { to: string; label: string; icon: ReactNode; section: Section; need?: Perm | Perm[]; /** show: false leaves it out */ show?: boolean; children?: { to: string; label: string; need?: Perm | Perm[] }[]; };

/** Settings pages, grouped for the navigation inside Settings. */
const settingsGroups: { title: string; items: { to: string; label: string }[] }[] = [
  { title: "Library", items: [{ to: "/settings/media", label: "Media management" }, { to: "/settings/profiles", label: "Profiles" }] },
  { title: "Sources & search", items: [{ to: "/settings/sources", label: "Source modules" }, { to: "/settings/search", label: "Search & throttling" }, { to: "/settings/metadata", label: "Metadata" }, { to: "/settings/downloads", label: "Downloads" }, { to: "/settings/schedule", label: "Schedule" }] },
  { title: "Integrations", items: [{ to: "/settings/library", label: "Library servers" }, { to: "/settings/notifications", label: "Notifications" }, { to: "/settings/media-servers", label: "Media servers" }, { to: "/settings/reading", label: "Reading apps" }, { to: "/settings/soundtracks", label: "Soundtracks" }] },
  { title: "Users & access", items: [{ to: "/settings/users", label: "Users & groups" }, { to: "/settings/sso", label: "Single sign-on" }] },
  { title: "System", items: [{ to: "/settings/general", label: "General" }] },
];

/** SectionTabs is the row of tabs at the top of a section with several pages; it scrolls sideways when the tabs don't fit. */
function SectionTabs({ label: name, items }: { label: string; items: { to: string; label: string }[] }) {
  const row = useRef<HTMLElement>(null);
  const loc = useLocation();
  // keep the current page's tab in view when the row scrolls
  useEffect(() => {
    const nav = row.current, tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && tab && (tab.offsetLeft < nav.scrollLeft || tab.offsetLeft + tab.offsetWidth > nav.scrollLeft + nav.clientWidth)) nav.scrollLeft = tab.offsetLeft - 16;
  }, [loc.pathname]);
  return <nav ref={row} aria-label={name} className="-mt-1 mb-5 flex gap-1 overflow-x-auto border-b border-border">
    {items.map(c=><NavLink key={c.to} to={c.to} end className={({isActive})=>clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium",isActive?"border-accent text-fg":"border-transparent text-muted hover:text-fg")}>{label(c.label)}</NavLink>)}
  </nav>;
}

const wideQuery = "(min-width: 768px)";
/** useWide is whether the screen is wider than a phone (Tailwind's md). */
function useWide() {
  return useSyncExternalStore((listener) => {
    const query = window.matchMedia(wideQuery);
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, () => window.matchMedia(wideQuery).matches);
}

/**
 * SettingsHome is /settings: on a phone the grouped list of settings pages,
 * each of which then has Back to here; wider screens show the list beside
 * the first page instead.
 */
export function SettingsHome() {
  const wide = useWide();
  if (wide) return <Navigate to="/settings/media" replace />;
  return <>
    <PageHeader title={t("Settings")} />
    <nav aria-label={t("Settings")} className="flex flex-col gap-5">
      {settingsGroups.map(g=><section key={g.title}>
        <h2 className="px-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">{label(g.title)}</h2>
        <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-panel">
          {g.items.map(i=><Link key={i.to} to={i.to} className="flex min-h-12 items-center gap-3 px-4 py-3 text-sm font-medium active:bg-panel-2">
            <span className="flex-1">{label(i.label)}</span><ChevronRight className="size-4 text-muted"/>
          </Link>)}
        </div>
      </section>)}
    </nav>
  </>;
}

/** SettingsNav is the grouped list of settings pages beside them on wider screens. */
function SettingsNav() {
  return <>
    <nav aria-label={t("Settings")} className="hidden w-52 shrink-0 md:block">
      <div className="sticky top-0 flex flex-col gap-4">
        {settingsGroups.map(g=><div key={g.title}>
          <h2 className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{label(g.title)}</h2>
          {g.items.map(i=><NavLink key={i.to} to={i.to} className={({isActive})=>clsx("block rounded-md px-2.5 py-1.5 text-sm",isActive?"bg-panel-2 font-medium text-fg":"text-muted hover:bg-panel-2 hover:text-fg")}>{label(i.label)}</NavLink>)}
        </div>)}
      </div>
    </nav>
  </>;
}

export function Layout() {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const navigate = useNavigate();
  const { editing, canEdit, save, saving, ready, preferences } = useUIMode();
  const toast = useToast();
  const { data: status } = useAuthStatus();
  const siteName = status?.appearance?.instanceName || "mangarr";
  const hiddenNav = preferences.options?.hiddenNav ?? [];
  // this browser's choice, else the account's
  const storedCollapsed = (() => { try { return localStorage.getItem("mangarr:nav-collapsed"); } catch { return null; } })();
  const [collapsedLocal, setCollapsed] = useState<boolean | null>(storedCollapsed === null ? null : storedCollapsed === "true");
  const collapsed = collapsedLocal ?? !!preferences.options?.sidebarCollapsed;
  // the start page, once per visit, when the app opens on the library
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !ready) return;
    started.current = true;
    let seen = false;
    try { seen = sessionStorage.getItem("mangarr:started") === "1"; sessionStorage.setItem("mangarr:started", "1"); } catch { /* private mode */ }
    const start = preferences.options?.startPage || status?.appearance?.startPage || "series";
    const to = { series: "", discover: "/discover", updates: "/updates", continue: "/?q=reading%3Dreading&sort=read" }[start] ?? "";
    if (!seen && to && loc.pathname === "/" && !loc.search) navigate(to, { replace: true });
  }, [ready]);
  const drawer = useRef<HTMLElement>(null);
  const attemptedRoute = useRef("");
  const management = /^(\/add|\/activity|\/wanted|\/sources|\/settings|\/system|\/cleanup|\/duplicates|\/import)(\/|$)/.test(loc.pathname);
  const routePermission: Perm[] = loc.pathname.startsWith("/add") ? ["library.add", "requests.manage"] : loc.pathname.startsWith("/activity") ? ["queue.manage"] : /^(\/wanted|\/sources)(\/|$)/.test(loc.pathname) ? ["library.edit"] : ["admin"];
  const routeKey = loc.pathname + loc.search;
  useEffect(() => {
    if (!management) { attemptedRoute.current = ""; return; }
    if (ready && can(routePermission) && !editing && !saving && attemptedRoute.current !== routeKey) {
      attemptedRoute.current = routeKey;
      void save({mode:"editing"}).then(()=>toast.info(t("Switched to Manage mode"),t("This page is for managing the library."))).catch(e=>toast.fromError(e));
    }
  }, [routeKey, management, editing, saving, save, ready]);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = drawer.current;
    const focusable = () => Array.from(panel?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),select,input,[tabindex="0"]') ?? []).filter(el => el.getClientRects().length > 0);
    focusable()[0]?.focus();
    const keydown = (e:KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
      if (e.key === "Tab") {
        const items = focusable(), first = items[0], last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    const desktop = window.matchMedia("(min-width: 768px)");
    const resized = () => { if (desktop.matches) setOpen(false); };
    document.addEventListener("keydown",keydown);
    desktop.addEventListener("change",resized);
    return () => { document.removeEventListener("keydown",keydown); desktop.removeEventListener("change",resized); previous?.focus(); };
  }, [open]);
  const switchMode = async () => {
    try {
      if (editing && management) navigate("/");
      await save({mode:editing?"reading":"editing"});
    } catch(e) { toast.fromError(e); }
  };
  const { account, can, isAdmin, name } = useAccount();
  const { data: queue } = useQueue({ pageSize: 1 }, can("activity.view"));
  const queued = queue?.total ?? 0;
  const queuePaused = !!queue?.state?.paused;
  useTitleBadge(queued > 0 && !queuePaused ? `(${queued})` : "");
  const { data: health } = useHealth(isAdmin);
  const qc = useQueryClient();
  const issues = (health?.checks ?? []).filter((c) => c.type === "error" || c.type === "warning").length;
  const { data: requestCount } = usePendingRequests(can(["requests.manage", "library.manage"]));
  const pendingRequests = requestCount?.pending ?? 0;
  const { data: unseen } = useUpdatesUnseen();
  const unseenUpdates = unseen?.count ?? 0;

  // in a phone's browser tab the page itself scrolls (index.css), so the
  // browser can run it under its status bar and shrink its address bar
  const [pageScroll] = useState(() => !isStandalone());
  const offlineReady = useOfflineReady();
  const reachable = useReachable();
  // chapters saving or waiting to be saved on this device, counted on the tab
  const savedHere = useSavedChapters();
  const savingCount = Object.values(savedHere).filter(stillSaving).length + useSaveQueue().filter((q) => !savedHere[q.id]).length;
  const nav: NavItem[] = [
    { to: "/", section: "library", label: "Series", icon: <BookOpen className="size-4" /> },
    { to: "/discover", section: "library", label: "Discover", icon: <Compass className="size-4" /> },
    { to: "/updates", section: "library", label: "Updates", icon: <BellRing className="size-4" /> },
    { to: "/add", section: "manage", label: "Add series", icon: <PlusCircle className="size-4" />, need: "library.add" },
    { to: "/requests", section: "library", label: "Requests", icon: <Inbox className="size-4" />, need: ["requests.create", "requests.manage", "library.manage"] },
    { to: "/on-device", section: "library", label: "On device", icon: <Smartphone className="size-4" />, show: offlineReady },
    { to: "/import", section: "manage", label: "Import library", icon: <FileUp className="size-4" />, need: "admin" },
    {
      to: "/activity",
      section: "manage",
      label: "Activity",
      icon: <Download className="size-4" />,
      need: "activity.view",
      children: [
        { to: "/activity/downloads", label: "Downloads" },
        { to: "/activity/processing", label: "Processing" },
        { to: "/activity/history", label: "History", need: "queue.manage" },
        { to: "/activity/blocklist", label: "Blocklist", need: "queue.manage" },
      ],
    },
    { to: "/wanted", section: "manage", label: "Wanted", icon: <AlertCircle className="size-4" />, need: "library.edit" },
    { to: "/sources", section: "manage", label: "Sources", icon: <Compass className="size-4" />, need: "library.edit" },
    { to: "/cleanup", section: "manage", label: "Cleanup", icon: <Eraser className="size-4" />, need: "admin" },
    { to: "/duplicates", section: "manage", label: "Library check", icon: <CopyCheck className="size-4" />, need: "admin" },
    {
      to: "/settings",
      section: "admin",
      label: "Settings",
      icon: <Settings className="size-4" />,
      need: "admin",
      children: settingsGroups.flatMap((g) => g.items),
    },
    {
      to: "/system",
      section: "admin",
      label: "System",
      icon: <Server className="size-4" />,
      need: "admin",
      children: [
        { to: "/system/status", label: "Status" },
        { to: "/system/storage", label: "Storage" },
        { to: "/system/performance", label: "Performance" },
        { to: "/system/tasks", label: "Tasks" },
        { to: "/system/workers", label: "Workers" },
        { to: "/system/compare-models", label: "Compare models" },
        { to: "/system/backups", label: "Backups" },
        { to: "/system/recycle-bin", label: "Recycle bin" },
        { to: "/system/database", label: "Database" },
        { to: "/system/logs", label: "Logs" },
      ],
    },
  ];

  // Activity and System pages share a row of tabs instead of nesting in the sidebar
  const tabsFor = nav.find((item) => (item.to === "/activity" || item.to === "/system") && loc.pathname.startsWith(item.to) && (!item.need || can(item.need)));
  // so does My account, with the parts this kind of account has
  const user = account?.kind === "user";
  const accountTabs = [
    { to: "/account", label: "Profile", show: true },
    { to: "/account/languages", label: "Languages", show: user },
    { to: "/account/notifications", label: "Notifications", show: user },
    { to: "/account/apps", label: "Apps & servers", show: user || can("apps") },
    { to: "/account/security", label: "Security", show: user },
  ].filter((tab) => tab.show);
  const onAccount = loc.pathname === "/account" || loc.pathname.startsWith("/account/");

  // phones: the top bar names the page and goes back up from a page under another
  const pageTitle = usePageTitle();
  const parent = parentOf(loc.pathname);
  const back = useBack(parent ?? "/");
  // phones: the library's pages sit in a tab bar along the bottom
  // offline only the library and what this device has saved can open
  const tabBar = nav.filter((item) => item.section === "library" && item.show !== false && !hiddenNav.includes(item.to) && (!item.need || can(item.need)) && (item.to !== "/requests" || can("requests.create")) && (reachable || item.to === "/" || item.to === "/on-device"));

  const logout = async () => {
    await api.POST("/api/v1/auth/logout");
    qc.clear();
    window.location.reload();
  };

  const sidebar = (mobile = false) => {
    const compact = collapsed && !mobile;
    return <div className="flex h-full min-h-0 flex-col p-3 text-sm" style={mobile ? {paddingTop:"max(0.75rem, var(--safe-top))",paddingBottom:"max(0.75rem, env(safe-area-inset-bottom))"} : undefined}>
      <div className="mb-3 flex shrink-0 items-center gap-2 px-1">
        {!compact && <><img src="./favicon.svg" className="size-7" alt="" /><span className="flex-1 truncate text-lg font-semibold">{siteName}</span></>}
        <button className="rounded p-2 text-muted hover:bg-panel-2 hover:text-fg" aria-label={mobile?t("Close navigation"):compact?t("Expand navigation"):t("Collapse navigation")} title={mobile?t("Close navigation"):compact?t("Expand navigation"):t("Collapse navigation")} onClick={()=>{
          if(mobile)setOpen(false);
          else {setCollapsed(!collapsed);try{localStorage.setItem("mangarr:nav-collapsed",String(!collapsed));}catch{/* private mode */}void save({options:{sidebarCollapsed:!collapsed}}).catch(()=>undefined);}
        }}>{mobile?<X className="size-4"/>:compact?<PanelLeftOpen className="size-4"/>:<PanelLeftClose className="size-4"/>}</button>
      </div>
      {canEdit&&(compact
        ? <button disabled={saving} title={editing?t("Switch to reading mode"):t("Switch to editing mode")} aria-label={editing?t("Switch to reading mode"):t("Switch to editing mode")} onClick={()=>void switchMode()} className="mb-3 flex shrink-0 justify-center rounded-md py-2 text-muted hover:bg-panel-2 hover:text-fg disabled:opacity-50">{editing?<Pencil className="size-4"/>:<BookOpen className="size-4"/>}</button>
        : <div role="group" aria-label={t("Mode")} className="mb-3 grid shrink-0 grid-cols-2 gap-0.5 rounded-lg border border-border bg-bg p-0.5">
            {([["reading",t("Read")],["editing",t("Manage")]] as const).map(([mode,text])=>{
              const on = (mode==="editing")===editing;
              return <button key={mode} type="button" aria-pressed={on} disabled={saving} onClick={()=>{if(!on)void switchMode();}} className={clsx("rounded-md py-1.5 text-sm font-medium disabled:opacity-50",on?"bg-panel-2 text-fg shadow-sm":"text-muted hover:text-fg")}>{text}</button>;
            })}
          </div>)}
      <nav aria-label={t("Navigation")} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [&_a:focus-visible]:-outline-offset-2">
        {(["library","manage","admin"] as const).map(section=>{
          const items = nav.filter(item => item.section === section && item.show !== false && !hiddenNav.includes(item.to) && (!item.need || can(item.need)) && (editing || item.to === "/" || item.to === "/discover" || item.to === "/updates" || item.to === "/on-device" || (item.to === "/requests" && can("requests.create")) || (item.to === "/activity" && !can("queue.manage"))));
          if (!items.length) return null;
          const title = {library:t("Library"),manage:t("Manage"),admin:t("Admin")}[section];
          return <div key={section} role="group" aria-label={title} className="mb-2 space-y-0.5">
            {compact ? <div aria-hidden className="mx-2 mb-1 border-t border-border first:hidden" /> : <h2 className="px-2.5 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{title}</h2>}
            {items.map(item=>{
          const active = item.to === "/" ? loc.pathname === "/" || loc.pathname.startsWith("/series") : loc.pathname.startsWith(item.to);
          const count = item.to === "/activity" ? queued : item.to === "/requests" && editing ? pendingRequests : item.to === "/system" ? issues : item.to === "/updates" ? unseenUpdates : item.to === "/on-device" ? savingCount : 0;
          return <div key={item.to}>
            <NavLink to={item.to==="/settings"?"/settings":item.children?item.children[0].to:item.to} title={label(item.label)} aria-label={label(item.label)} onClick={()=>setOpen(false)} className={clsx("flex items-center gap-2.5 rounded-md px-2.5 font-medium",mobile?"min-h-10 py-2":"min-h-8 py-1.5",compact&&"justify-center",active?"bg-panel-2 text-fg":"text-muted hover:bg-panel-2 hover:text-fg")}>
              <span className="shrink-0">{item.icon}</span>
              {!compact&&<><span className="flex-1">{label(item.label)}</span>{item.to==="/activity"&&queuePaused&&<span title={t("Queue paused")} aria-label={t("Queue paused")} className="flex items-center rounded-full bg-warn/15 px-1.5 py-0.5 text-warn"><Pause className="size-3"/></span>}{count>0&&<span className="rounded-full bg-primary px-1.5 text-xs font-medium text-white">{count}</span>}</>}
            </NavLink>
          </div>;
            })}
          </div>;
        })}
      </nav>
      <footer className="mt-2 shrink-0 space-y-1 border-t border-border pt-2">
        <NavLink to="/account" title={name||t("My account")} aria-label={t("My account")} onClick={()=>setOpen(false)} className={({isActive})=>clsx("flex items-center gap-2.5 rounded-md px-2.5 py-2 font-medium",compact&&"justify-center",isActive?"bg-panel-2 text-fg":"text-muted hover:bg-panel-2 hover:text-fg")}>
          <UserRound className="size-4 shrink-0"/>{!compact&&<span className="min-w-0 flex-1 truncate">{name||t("My account")}</span>}
        </NavLink>
        <div className={clsx("flex items-center gap-2 px-2 text-xs text-muted",compact?"justify-center":"justify-between")}>
          {!compact&&<span>{editing&&can("activity.view")&&<span className="flex items-center gap-1">{queuePaused?<Pause className="size-3.5 text-warn"/>:<Activity className="size-3.5"/>}{queued} {queuePaused?`· ${t("paused")}`:t("in queue")}</span>}</span>}
          {/* with logins turned off there is nothing to log out of */}
          {!status?.authDisabled&&<button title={t("Log out")} aria-label={t("Log out")} className="flex shrink-0 items-center gap-1 whitespace-nowrap py-2 hover:text-fg" onClick={logout}><LogOut className="size-3.5"/>{!compact&&t("Log out")}</button>}
        </div>
      </footer>
    </div>;
  };

  // --nav-width lets fixed bars in pages line up with the content column
  // pinch zoom is for the reader only; the rest of the app stays at its size
  // --tabbar-h does the same for the phone's bottom tab bar
  return <div data-tabbar={tabBar.length>1||undefined} data-page-scroll={pageScroll||undefined} className="flex h-dvh touch-pan-x touch-pan-y overflow-hidden" style={{"--nav-width":collapsed?"4rem":"15rem",padding:"var(--safe-top) env(safe-area-inset-right) var(--root-pb, env(safe-area-inset-bottom)) env(safe-area-inset-left)"} as CSSProperties}>
    <aside data-testid="desktop-navigation" className={clsx("hidden shrink-0 border-r border-border bg-panel md:block",collapsed?"w-16":"w-60")}>{sidebar()}</aside>
    {open&&<div className="fixed inset-0 z-40 bg-black/60 md:hidden" onClick={()=>setOpen(false)}>
      <aside ref={drawer} role="dialog" aria-modal="true" aria-label={t("Navigation")} className="h-dvh w-72 max-w-[85vw] border-r border-border bg-panel" onClick={e=>e.stopPropagation()}>{sidebar(true)}</aside>
    </div>}
    <div inert={open} className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2 md:hidden">
        {parent
          ? <button onClick={back} aria-label={t("Back")} title={t("Back")} className="rounded-md p-2 text-muted active:bg-panel-2"><ArrowLeft className="size-5"/></button>
          : <button onClick={()=>setOpen(true)} aria-label={t("Open navigation")} aria-expanded={open} className="rounded-md p-2 text-muted active:bg-panel-2"><Menu className="size-5"/></button>}
        <span className="min-w-0 flex-1 truncate px-1 font-semibold">{pageTitle||siteName}</span>
        <TopBarSlot/>
        {parent&&<button onClick={()=>setOpen(true)} aria-label={t("Open navigation")} aria-expanded={open} className="rounded-md p-2 text-muted active:bg-panel-2"><Menu className="size-5"/></button>}
      </header>
      {/* relative: hidden labels (sr-only) are absolute, and would otherwise
          stretch the page itself and give it a second scrollbar */}
      <main className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-4 md:p-6">
        <OfflineBanner/>
        {tabsFor&&<SectionTabs label={label(tabsFor.label)} items={tabsFor.children!.filter((c)=>!c.need||can(c.need))}/>}
        {onAccount&&accountTabs.length>1&&<SectionTabs label={t("My account")} items={accountTabs}/>}
        {loc.pathname.startsWith("/settings")&&can("admin")
          ? <div className="md:flex md:gap-8"><SettingsNav/><div className="min-w-0 flex-1"><RouteBoundary><Outlet/></RouteBoundary></div></div>
          : <RouteBoundary><Outlet/></RouteBoundary>}
      </main>
      {/* a floating glass pill: pages scroll on under it, blurred */}
      {tabBar.length>1&&<nav aria-label={t("Library")} className="fixed inset-x-3 z-20 flex h-15 items-center gap-0.5 rounded-full border border-fg/10 bg-panel-2/60 px-1.5 shadow-[0_8px_30px_rgb(0_0_0/0.45),inset_0_1px_0_rgb(255_255_255/0.08)] backdrop-blur-xl backdrop-saturate-150 md:hidden" style={{bottom:"calc(env(safe-area-inset-bottom) + 0.5rem)"}}>
        {tabBar.map(item=>{
          const active = item.to === "/" ? loc.pathname === "/" || loc.pathname.startsWith("/series") : loc.pathname.startsWith(item.to);
          const count = item.to === "/requests" && editing ? pendingRequests : item.to === "/on-device" ? savingCount : 0;
          return <Link key={item.to} to={item.to} aria-current={active?"page":undefined} className={clsx("relative flex h-12 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[10.5px] font-medium active:bg-fg/10",active?"bg-fg/10 text-accent-2":"text-fg/80")}>
            <span className="[&>svg]:size-5">{item.icon}</span><span className="max-w-full truncate px-1">{label(item.label)}</span>
            {count>0&&<span className="absolute right-1/2 top-1.5 translate-x-5 rounded-full bg-primary px-1.5 text-[10px] text-white">{count}</span>}
          </Link>;
        })}
      </nav>}
    </div>
  </div>;
}
