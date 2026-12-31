import { getLocale, t as tr, t, label } from "../../lib/i18n/core";
import { useUIPreferences } from "../../lib/uiPreferences";
import { useState, type FormEvent, type ReactNode } from "react";
import clsx from "clsx";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, ChevronDown, ChevronRight, Copy, Download, KeyRound, Languages, Link2, LogOut, Monitor, Shield, SlidersHorizontal, Smartphone, Unlink } from "lucide-react";
import { SectionTabs } from "../../components/Layout";
import { api, apiUrl, unwrap } from "../../api/client";
import { DynamicForm, defaultsOf } from "../../components/DynamicForm";
import { Badge, Button, Card, Confirm, ErrorBox, Field, IconButton, Input, PageHeader, Select, Switch } from "../../components/ui";
import { appAddress, DevicesCard, Guide, type App } from "../settings/ReadingApps";
import { useAccount, useAccountPages, useLogout } from "../../lib/account";
import { useMedia } from "../../lib/media";
import { useAuthStatus } from "../../api/queries";
import { AccentPicker, StartPageOptions } from "../../components/AccentPicker";
import { languageName, relative } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { ReadingStatsCard } from "./ReadingStats";
import { MessengerCard } from "./MessengerCard";
import { MyLanguagesCard } from "./MyLanguages";
import { YourDataCard } from "./YourDataCard";
import { ReadingListsCard } from "./ReadingListsCard";

/** permission is what a permission lets you do, after "You can". */
const permission: Record<string, () => string> = {
  "library.manage": () => t("manage the library"),
  "library.add": () => t("add titles"),
  "library.edit": () => t("edit titles"),
  "library.delete": () => t("delete titles and files"),
  "queue.manage": () => t("manage the queue"),
  "requests.manage": () => t("handle requests"),
  "requests.create": () => t("request titles"),
  "activity.view": () => t("see downloads and processing"),
  apps: () => t("use reading apps"),
  download: () => t("download files"),
};

/** browser names a session's device from its user agent. */
function browser(ua: string) {
  // every browser on an iPhone or iPad also says Safari
  const b = /Edg(iOS|A)?\//.test(ua) ? "Edge" : /(Firefox|FxiOS)\//.test(ua) ? "Firefox" : /(Chrome|CriOS)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPad/.test(ua) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

/**
 * AccountPage is My account. A computer has its pages as tabs under the
 * heading; a phone lists them on Profile, and each has Back to there.
 */
export function AccountPage() {
  const { account, can } = useAccount();
  const pages = useAccountPages();
  const wide = useMedia("(min-width: 768px)");
  const { section = "" } = useParams();
  const { hash, search, pathname } = useLocation();
  const user = account?.kind === "user";
  // older links pointed at the notifications card on one long page
  if (!section && (hash === "#notifications" || /[?&](linked|messenger_error)=/.test(search))) return <Navigate to={`/account/notifications${search}`} replace />;
  const here = pages.find((p) => p.to === pathname.replace(/\/+$/, ""));
  if (account && !here) return <Navigate to="/account" replace />;
  const name = section && here ? label(here.label) : t("My account");
  return (
    <>
      {/* a phone's top bar already names the page */}
      <div className="max-md:sr-only [&>div]:md:mb-3"><PageHeader title={wide ? t("My account") : name} docTitle={name} /></div>
      {wide && pages.length > 1 && <SectionTabs label={t("My account")} items={pages} />}
      <div className="flex flex-col gap-4 md:gap-5">
        {!section && <>
          <WhoCard />
          {!wide && <PageRows pages={pages} />}
          <ReadingStatsCard />
          <ReadingListsCard />
          {!wide && <LogoutButton />}
        </>}
        {section === "preferences" && <PreferencesCards />}
        {section === "languages" && <>
          {user && <MyLanguagesCard />}
          <ChapterListsCard />
        </>}
        {section === "notifications" && <MessengerCard />}
        {section === "apps" && <>
          {can("apps") && <ReadingAppsCards />}
          {user && <LibraryAccountsCard />}
        </>}
        {section === "data" && <YourDataCard />}
        {section === "security" && account && <>
          {!account.ssoOnly && <PasswordCard username={account.username ?? ""} />}
          <SessionsCard />
        </>}
      </div>
    </>
  );
}

/** WhoCard is whose account this is and what it may do. */
function WhoCard() {
  const { account, name, isAdmin } = useAccount();
  if (!account) return null;
  if (account.kind !== "user") {
    return <p className="text-sm text-muted">{account.kind === "anonymous" ? t("Logins are turned off (MANGARR_AUTH_DISABLED)") : t("Signed in with the API key")}</p>;
  }
  const things = [t("read the library"), ...(account.permissions ?? []).map((p) => permission[p]?.() ?? p)];
  const locale = getLocale();
  const list = new Intl.ListFormat(locale === "en" ? "en-GB" : locale).format(things);
  return (
    <div className="flex items-center gap-4">
      <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-full bg-primary text-2xl font-semibold text-white md:size-16">{[...name][0]?.toUpperCase()}</span>
      <div className="min-w-0">
        <h2 className="truncate text-xl font-semibold">{name}</h2>
        <p className="mt-0.5 text-sm text-muted">
          {account.group && t("{group} group.", { group: account.group }) + " "}
          {isAdmin ? t("You can do everything.") : t("You can {things}.", { things: list })}
        </p>
      </div>
    </div>
  );
}

const pageIcons: Record<string, ReactNode> = {
  "/account/preferences": <SlidersHorizontal />,
  "/account/languages": <Languages />,
  "/account/notifications": <Bell />,
  "/account/apps": <Smartphone />,
  "/account/data": <Download />,
  "/account/security": <Shield />,
};

/** PageRows lists the other pages of My account on a phone, each with how it is set now. */
function PageRows({ pages }: { pages: { to: string; label: string }[] }) {
  const { account, can } = useAccount();
  const user = account?.kind === "user";
  const { data: languages } = useQuery({ queryKey: ["me", "languages"], queryFn: () => unwrap(api.GET("/api/v1/me/languages")), enabled: user });
  const { data: messenger } = useQuery({ queryKey: ["me-messenger"], queryFn: () => unwrap(api.GET("/api/v1/me/messenger")), enabled: user });
  const { data: devices } = useQuery({ queryKey: ["reading", "keys", false], queryFn: () => unwrap(api.GET("/api/v1/reading/keys", { params: { query: { all: false } } })), enabled: can("apps") });
  const { data: sessions } = useQuery({ queryKey: ["me", "sessions"], queryFn: () => unwrap(api.GET("/api/v1/me/sessions")), enabled: user });
  const modes = { off: t("Off"), instant: t("Instant"), daily_digest: t("Daily digest"), instant_and_digest: t("Instant and a daily digest") };
  const counted = (n: number, one: string, many: string) => (n === 1 ? one : many);
  // a page whose answer isn't here yet just has its name
  const now: Record<string, string | undefined> = {
    "/account/preferences": t("Language, theme, start page"),
    "/account/languages": !user ? undefined : languages?.perLibrary ? t("Per library") : languages?.languages && (languages.languages.map(languageName).join(", ") || t("Every language")),
    "/account/notifications": messenger?.links && (messenger.links.length ? [...messenger.links.map((l) => (l.kind === "discord" ? "Discord" : "Telegram")), modes[messenger.mode].toLocaleLowerCase(getLocale())].join(", ") : t("Not linked")),
    "/account/apps": Array.isArray(devices) ? counted(devices.length, t("1 device"), t("{count} devices", { count: devices.length })) : undefined,
    "/account/data": t("Export or bring your library"),
    "/account/security": Array.isArray(sessions) ? [!account?.ssoOnly && t("Password"), counted(sessions.length, t("1 browser"), t("{count} browsers", { count: sessions.length })).toLocaleLowerCase(getLocale())].filter(Boolean).join(", ") : undefined,
  };
  return (
    <nav aria-label={t("My account")} className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-panel">
      {pages.filter((p) => pageIcons[p.to]).map((p) => (
        <Link key={p.to} to={p.to} className="flex min-h-15 items-center gap-3.5 px-3.5 py-2 active:bg-panel-2">
          <span className="shrink-0 text-muted [&>svg]:size-5">{pageIcons[p.to]}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-base font-medium leading-snug">{label(p.label)}</span>
            {now[p.to] && <span className="block truncate text-sm text-muted">{now[p.to]}</span>}
          </span>
          <ChevronRight className="size-4.5 shrink-0 text-muted" />
        </Link>
      ))}
    </nav>
  );
}

/** LogoutButton ends a phone's Profile; with logins turned off there is nothing to log out of. */
function LogoutButton() {
  const { data: status } = useAuthStatus();
  const logout = useLogout();
  if (!status || status.authDisabled) return null;
  return <Button className="min-h-11 w-full justify-center" icon={<LogOut className="size-4" />} onClick={logout}>{t("Log out")}</Button>;
}

/** ReadingAppsCards: your devices, then how to connect another app. */
function ReadingAppsCards() {
  const { data: st, error } = useQuery({ queryKey: ["reading", "status"], queryFn: () => unwrap(api.GET("/api/v1/reading/status")) });
  const [app, setApp] = useState<App | null>(null);
  const [exporting, setExporting] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  if (error) return <Card title={t("Reading apps")}><ErrorBox error={error} /></Card>;
  if (!st) return null;
  if (!st.enabled) {
    return (
      <Card title={t("Reading apps")}>
        <p className="text-sm text-muted">{t("Mihon, KMReader, Paperback and KOReader can read this library once an administrator turns on reading apps.")}</p>
      </Card>
    );
  }
  const address = appAddress(st.publicUrl, st.address);
  const exportMihon = async () => {
    setExporting(true);
    try {
      const response = await fetch(apiUrl("api/v1/reading/mihon-backup"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { detail?: string; title?: string };
        throw new Error(body.detail || body.title || response.statusText);
      }
      const blob = await response.blob();
      const file = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] || "mangarr-mihon.tachibk";
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = file;
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 0);
      qc.invalidateQueries({ queryKey: ["reading", "keys"] });
      toast.success(tr("Mihon setup backup downloaded"));
    } catch (error) {
      toast.fromError(error, tr("Could not export Mihon backup"));
    } finally {
      setExporting(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      toast.success(tr("Address copied"));
    } catch {
      toast.error(tr("Couldn't copy: select the address and copy it by hand"));
    }
  };
  return (
    <>
      <DevicesCard />
      <Card title={t("Connect an app")}>
        <p className="mb-3 text-sm text-muted">{t("Pick your app to see its steps.")}</p>
        <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-md bg-panel-2 px-3 py-2.5 text-sm">
          <span className="text-muted max-sm:flex-1">{t("Server address")}</span>
          <code className="min-w-0 flex-1 break-all max-sm:order-last max-sm:basis-full">{address}</code>
          <Button size="sm" icon={<Copy className="size-3.5" />} onClick={copy}>{t("Copy")}</Button>
        </div>
        <div className="grid grid-cols-2 gap-2 md:gap-3 lg:grid-cols-4">
          {apps.map((a) => (
            <button
              key={a.value}
              type="button"
              aria-expanded={app === a.value}
              onClick={() => setApp(app === a.value ? null : a.value)}
              className={clsx("flex min-h-12 items-center gap-2 rounded-md border px-3.5 py-1.5 text-left text-sm", app === a.value ? "border-accent bg-accent/10" : "border-border hover:bg-panel-2")}
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{a.name}</span>
                <span className="block text-xs text-muted">{a.on()}</span>
              </span>
              {app === a.value ? <ChevronDown className="size-4 shrink-0 text-muted" /> : <ChevronRight className="size-4 shrink-0 text-muted" />}
            </button>
          ))}
        </div>
        {app && (
          <section aria-label={apps.find((a) => a.value === app)?.name} className="mt-4 text-sm">
            <Guide app={app} address={address} />
          </section>
        )}
        {app === "mihon" && (
          <div className="mt-5 rounded-lg border border-border bg-panel-2 p-4">
            <h3 className="text-sm font-medium">{t("Set up Mihon from a backup")}</h3>
            <p className="mt-1 text-sm text-muted">{t("Download your visible library and current progress with this server address already configured. The file contains a new device key; revoke that device above if the file is lost or replaced.")}</p>
            <Button className="mt-3" icon={<Download className="size-4" />} loading={exporting} onClick={exportMihon}>{t("Download Mihon setup backup")}</Button>
            <p className="mt-2 text-xs text-muted">{t("Install the Komga extension, then restore this file in Mihon under More → Backup and restore. Select library entries and source settings during restore.")}</p>
          </div>
        )}
      </Card>
    </>
  );
}

const apps: { value: App; name: string; on: () => string }[] = [
  { value: "mihon", name: "Mihon", on: () => "Android" },
  { value: "kmreader", name: "KMReader", on: () => "iPhone, iPad" },
  { value: "paperback", name: "Paperback", on: () => "iPhone, iPad" },
  { value: "koreader", name: "KOReader", on: () => t("E-readers") },
];

function PasswordCard({ username }: { username: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError(new Error(t("The new passwords don't match")));
      return;
    }
    setSaving(true);
    try {
      await unwrap(api.POST("/api/v1/auth/password", { body: { current, password } }));
      toast.success(tr("Password changed"), tr("Your other sessions were signed out"));
      qc.invalidateQueries({ queryKey: ["me", "sessions"] });
      setCurrent("");
      setPassword("");
      setConfirm("");
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card title={t("Password")}>
      <form onSubmit={submit} className="grid max-w-xl gap-4 sm:grid-cols-2">
        {/* tells a password manager whose password this is */}
        <input type="text" autoComplete="username" value={username} readOnly hidden />
        <Field label={t("Current password")} className="sm:col-span-2">
          <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </Field>
        <Field label={t("New password")} help={t("At least 8 characters.")}>
          <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
        </Field>
        <Field label={t("Confirm new password")}>
          <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </Field>
        {error !== null && (
          <div className="sm:col-span-2">
            <ErrorBox error={error} />
          </div>
        )}
        <div>
          <Button type="submit" icon={<KeyRound className="size-4" />} loading={saving}>{t("Change password")}</Button>
        </div>
      </form>
    </Card>
  );
}

function SessionsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, error } = useQuery({ queryKey: ["me", "sessions"], queryFn: () => unwrap(api.GET("/api/v1/me/sessions")) });
  const [everywhere, setEverywhere] = useState(false);
  const revoke = async (id: string) => {
    try {
      await unwrap(api.DELETE("/api/v1/me/sessions/{id}", { params: { path: { id } } }));
      qc.invalidateQueries({ queryKey: ["me", "sessions"] });
    } catch (e) {
      toast.fromError(e);
    }
  };
  const others = async () => {
    setEverywhere(false);
    try {
      await unwrap(api.POST("/api/v1/me/sessions/revoke-others"));
      qc.invalidateQueries({ queryKey: ["me", "sessions"] });
      toast.success(tr("Signed out everywhere else"));
    } catch (e) {
      toast.fromError(e);
    }
  };
  return (
    <Card
      title={t("Where you're signed in")}
      actions={
        (data?.length ?? 0) > 1 && (
          <Button size="sm" className="whitespace-nowrap" icon={<LogOut className="size-3.5" />} onClick={() => setEverywhere(true)}>{t("Sign out everywhere else")}</Button>
        )
      }
    >
      {error && <ErrorBox error={error} />}
      <div className="flex flex-col gap-2">
        {data?.map((s) => (
          <div key={s.id} className="flex items-center gap-3 rounded bg-panel-2 px-3 py-2 text-sm">
            {/iPhone|iPad|Android/.test(s.userAgent) ? <Smartphone className="size-4 shrink-0 text-muted" /> : <Monitor className="size-4 shrink-0 text-muted" />}
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">
                {browser(s.userAgent)} {s.current && <Badge tone="ok">{t("this browser")}</Badge>}
              </span>
              <span className="text-xs text-muted">
                {t("active {when}", { when: relative(s.lastSeenAt) })} · {t("signed in {when}", { when: relative(s.createdAt) })} · <span className="inline-block max-w-full break-all">{s.ip || tr("unknown address")}</span>
              </span>
            </div>
            {!s.current && (
              <IconButton title={t("Sign out")} onClick={() => revoke(s.id)}>
                <LogOut className="size-4" />
              </IconButton>
            )}
          </div>
        ))}
      </div>
      <Confirm
        open={everywhere}
        title={t("Sign out everywhere else?")}
        message={t("Every other browser has to sign in again. Reading apps keep working with their own keys.")}
        confirmLabel={t("Sign out")}
        onConfirm={() => void others()}
        onClose={() => setEverywhere(false)}
      />
    </Card>
  );
}

/** LibraryAccountsCard: link your own Komga/Kavita account so your progress syncs with it. */
function LibraryAccountsCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: servers, error } = useQuery({ queryKey: ["me-library-accounts"], queryFn: () => unwrap(api.GET("/api/v1/me/library-accounts")) });
  const [linking, setLinking] = useState<number | null>(null);
  const [creds, setCreds] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState(false);
  const [unlinking, setUnlinking] = useState<{ moduleId: number; name: string } | null>(null);
  if (error) return <Card title={t("Library servers")}><ErrorBox error={error} /></Card>;
  if (!servers?.length) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: ["me-library-accounts"] });
  const link = async (moduleId: number) => {
    setBusy(true);
    try {
      const credentials = Object.fromEntries(Object.entries(creds).map(([k, v]) => [k, String(v ?? "")]));
      await unwrap(api.POST("/api/v1/me/library-accounts", { body: { moduleId, credentials } }));
      toast.success(tr("Linked"), tr("Your progress there syncs with mangarr now."));
      setLinking(null);
      setCreds({});
      refresh();
    } catch (e) {
      toast.fromError(e, tr("Couldn't link it"));
    } finally {
      setBusy(false);
    }
  };
  const unlink = async (moduleId: number) => {
    setUnlinking(null);
    try {
      await unwrap(api.DELETE("/api/v1/me/library-accounts/{moduleId}", { params: { path: { moduleId } } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  return (
    <Card title={t("Library servers")}>
      <p className="mb-3 text-sm text-muted">{t("Read in Komga or Kavita with your own account, and your progress syncs both ways.")}</p>
      <div className="flex flex-col gap-2">
        {servers.map((srv) => (
          <div key={srv.moduleId} className="rounded-md bg-panel-2 px-3 py-2 text-sm">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{srv.name}</div>
                <div className="text-xs text-muted">
                  {srv.linked ? (
                    <>{t("Linked as") + " "}{srv.linked.externalUser || tr("you")}
                      {srv.linked.lastSyncAt && ` · ${t("synced {when}", { when: relative(srv.linked.lastSyncAt) })}`}
                      {srv.linked.live && " · "}
                      {srv.linked.live && (srv.linked.live.connected ? (
                        <Badge tone="ok" title={srv.linked.live.lastEventAt ? t("last change {when}", { when: relative(srv.linked.live.lastEventAt) }) : tr("connected")}>{t("live")}</Badge>
                      ) : (
                        <Badge tone="warn" title={srv.linked.live.error || tr("connecting")}>{t("reconnecting")}</Badge>
                      ))}
                    </>
                  ) : (
                    tr("Not linked")
                  )}
                </div>
                {srv.linked?.lastError && <div className="text-xs text-err">{srv.linked.lastError}</div>}
              </div>
              {srv.linked ? (
                <Button size="sm" icon={<Unlink className="size-4" />} onClick={() => setUnlinking(srv)}>{t("Unlink")}</Button>
              ) : (
                linking !== srv.moduleId && (
                  <Button
                    size="sm"
                    icon={<Link2 className="size-4" />}
                    onClick={() => {
                      setLinking(srv.moduleId);
                      setCreds(defaultsOf(srv.fields));
                    }}
                  >{t("Link")}</Button>
                )
              )}
            </div>
            {linking === srv.moduleId && (
              <form className="mt-3 flex flex-col gap-3 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); void link(srv.moduleId); }}>
                <DynamicForm fields={srv.fields} values={creds} onChange={setCreds} />
                <div className="flex justify-end gap-2">
                  <Button size="sm" type="button" onClick={() => setLinking(null)}>{t("Cancel")}</Button>
                  <Button size="sm" type="submit" variant="primary" loading={busy}>{t("Link")}</Button>
                </div>
              </form>
            )}
          </div>
        ))}
      </div>
      <Confirm
        open={!!unlinking}
        title={t("Unlink {name}?", { name: unlinking?.name ?? "" })}
        message={t("Your progress stops syncing with it. What is already synced stays in both places.")}
        confirmLabel={t("Unlink")}
        onConfirm={() => unlinking && void unlink(unlinking.moduleId)}
        onClose={() => setUnlinking(null)}
      />
    </Card>
  );
}

/** useOptions is the account's interface options and a way to save some of them. */
function useOptions() {
  const { preferences, save, saving, error } = useUIPreferences();
  const toast = useToast();
  const put = (change: Parameters<typeof save>[0]) => void save(change).catch((e) => toast.fromError(e));
  const options = preferences.options ?? {};
  return { preferences, options, put, set: (o: Partial<typeof options>) => put({ options: o }), saving, failed: error ? <div role="alert"><ErrorBox error={t("Could not save preferences")} /></div> : null };
}

function PreferencesCards() {
  const { preferences, options: o, put, set, saving, failed } = useOptions();
  const { data: status } = useAuthStatus();
  const serverTheme = { dark: t("Dark"), light: t("Light"), system: t("Follow system") }[status?.appearance?.theme ?? "dark"];
  // pages you can hide from the menu (Series and your account always stay)
  const hideable = [{ to: "/discover", label: t("Discover") }, { to: "/updates", label: t("Updates") }, { to: "/requests", label: t("Requests") }];
  const hidden = o.hiddenNav ?? [];
  return (
    <>
      <p className="text-sm text-muted">{t("Saved to your account as you change them, so they follow you to other devices.")}</p>
      {failed}
      <Card title={t("Look")}>
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label={t("Interface language")}>
              <Select disabled={saving} value={preferences.locale} onChange={(e) => put({ locale: e.target.value as typeof preferences.locale })}>
                <option value="auto">{t("Automatic")}</option><option value="en">English</option><option value="ru">Русский</option><option value="uk">Українська</option>
              </Select>
            </Field>
            <Field label={t("Theme")}>
              <Select value={o.theme ?? ""} onChange={(e) => set({ theme: e.target.value as typeof o.theme })}>
                <option value="">{t("Server's ({theme})", { theme: serverTheme })}</option>
                <option value="dark">{t("Dark")}</option>
                <option value="light">{t("Light")}</option>
                <option value="system">{t("Follow system")}</option>
              </Select>
            </Field>
          </div>
          <Field label={t("Accent colour")}>
            <AccentPicker value={o.accent ?? ""} onChange={(accent) => set({ accent })} defaultLabel={t("Server's")} />
          </Field>
        </div>
      </Card>
      <Card title={t("Navigation")}>
        <Field label={t("Start page")}>
          <Select value={o.startPage ?? ""} onChange={(e) => set({ startPage: e.target.value as typeof o.startPage })}>
            <option value="">{t("Server's default")}</option>
            <StartPageOptions />
          </Select>
        </Field>
        <h3 className="mb-1 mt-4 text-[13px] font-semibold text-muted">{t("Pages in the menu")}</h3>
        {hideable.map((item) => (
          <Switch row key={item.to} checked={!hidden.includes(item.to)} onChange={(on) => set({ hiddenNav: on ? hidden.filter((x) => x !== item.to) : [...hidden, item.to] })} label={item.label} />
        ))}
        {/* a phone has no sidebar to collapse */}
        <div className="mt-3 max-md:hidden">
          <Switch row checked={!!o.sidebarCollapsed} onChange={(v) => { try { localStorage.removeItem("mangarr:nav-collapsed"); } catch { /* private mode */ } set({ sidebarCollapsed: v }); }} label={t("Start with the sidebar collapsed")} />
        </div>
      </Card>
    </>
  );
}

/** ChapterListsCard is whether chapters of other language editions show in a title's list. */
function ChapterListsCard() {
  const { options: o, set, saving, failed } = useOptions();
  return (
    <Card title={t("In chapter lists")}>
      <Switch
        row
        disabled={saving}
        checked={o.otherLanguageChapters ?? true}
        onChange={(v) => set({ otherLanguageChapters: v })}
        label={<span className="min-w-0 flex-1">
          <span className="block">{t("Show chapters from other languages")}</span>
          <span className="block text-[13px] text-muted">{t("Chapters only another edition has appear with a language tag.")}</span>
        </span>}
      />
      {failed}
    </Card>
  );
}
