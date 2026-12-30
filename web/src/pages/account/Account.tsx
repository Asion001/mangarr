import { t as tr, t, label } from "../../lib/i18n/core";
import { useUIPreferences } from "../../lib/uiPreferences";
import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, KeyRound, Link2, LogOut, Monitor, Smartphone, Unlink } from "lucide-react";
import { useOfflineReady } from "../../components/OnDevice";
import { useSavedChapters } from "../../lib/offline/store";
import { api, apiUrl, unwrap } from "../../api/client";
import { DynamicForm, defaultsOf } from "../../components/DynamicForm";
import { Badge, Button, ButtonLink, Card, Confirm, ErrorBox, Field, IconButton, Input, PageHeader, Select, Switch, Tabs } from "../../components/ui";
import { appAddress, appTabs, DevicesCard, Guide, type App } from "../settings/ReadingApps";
import { useAccount } from "../../lib/account";
import { useAuthStatus } from "../../api/queries";
import { AccentPicker, StartPageOptions } from "../../components/AccentPicker";
import { bytes, relative } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { ReadingStatsCard } from "./ReadingStats";
import { MessengerCard } from "./MessengerCard";
import { MyLanguagesCard } from "./MyLanguages";
import { YourDataCard } from "./YourDataCard";
import { ReadingListsCard } from "./ReadingListsCard";
import { ProgressSyncPanel } from "../settings/ProgressSync";

const permLabel: Record<string, string> = {
  "library.manage": "Manage the library",
  "library.add": "Add titles",
  "library.edit": "Edit titles",
  "library.delete": "Delete titles and files",
  "queue.manage": "Manage the queue",
  "requests.manage": "Handle requests",
  "requests.create": "Request titles",
  "activity.view": "See downloads and processing",
  apps: "Reading apps",
  download: "Download files",
};

/** browser names a session's device from its user agent. */
function browser(ua: string) {
  // every browser on an iPhone or iPad also says Safari
  const b = /Edg(iOS|A)?\//.test(ua) ? "Edge" : /(Firefox|FxiOS)\//.test(ua) ? "Firefox" : /(Chrome|CriOS)\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPad/.test(ua) ? "iPad" : /iPhone/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

/** AccountPage is My account; its sections are the tabs above it (see Layout). */
export function AccountPage() {
  const { account, name, can, isAdmin } = useAccount();
  const { section = "" } = useParams();
  const { hash, search } = useLocation();
  const user = account?.kind === "user";
  // older links pointed at the notifications card on one long page
  if (!section && (hash === "#notifications" || /[?&](linked|messenger_error)=/.test(search))) return <Navigate to={`/account/notifications${search}`} replace />;
  if (account && section && !(user || (section === "apps" && can("apps")))) return <Navigate to="/account" replace />;
  if (section) {
    return (
      <>
        <PageHeader title={t("My account")} docTitle={t("My account")} />
        <div className="flex flex-col gap-6">
          {section === "languages" && <MyLanguagesCard />}
          {section === "notifications" && <MessengerCard />}
          {section === "apps" && <>
            {user && <LibraryAccountsCard />}
            {can("apps") && <ReadingAppsCard />}
          </>}
          {section === "security" && <>
            {!account?.ssoOnly && <PasswordCard username={account?.username ?? ""} />}
            <SessionsCard />
          </>}
        </div>
      </>
    );
  }
  return (
    <>
      <PageHeader title={t("My account")} subtitle={
          account?.kind === "user" ? t("Signed in as {name}", { name: account.username }) : account?.kind === "anonymous" ? tr("Logins are turned off (MANGARR_AUTH_DISABLED)") : tr("Signed in with the API key")
        } />
      <div className="flex flex-col gap-6">
        <InterfaceCard />
        {user && <Card title={name}>
          <div className="flex flex-col gap-2 text-sm">
            <div>{t("Group") + " "}<Badge tone="info">{account?.group || "—"}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted">{t("You can:")}</span>
              {/* an administrator has every permission: one badge says it */}
              {isAdmin ? <Badge>{t("Everything")}</Badge> : <>
                {t("read the library")}{(account?.permissions ?? []).map((p) => <Badge key={p}>{label(permLabel[p] ?? p)}</Badge>)}
              </>}
            </div>
          </div>
        </Card>}
        <ReadingStatsCard />
        <ReadingListsCard />
        <YourDataCard />
        <OnDeviceCard />
      </div>
    </>
  );
}

/** OnDeviceCard points at the chapters saved in this browser. */
function OnDeviceCard() {
  const ready = useOfflineReady();
  const saved = Object.values(useSavedChapters());
  if (!ready && saved.length === 0) return null;
  const size = saved.reduce((n, c) => n + c.bytes, 0);
  return (
    <Card title={t("On this device")} actions={<ButtonLink to="/on-device" size="sm" icon={<Smartphone className="size-3.5" />}>{t("Open")}</ButtonLink>}>
      <p className="text-sm text-muted">
        {saved.length ? `${t("{count} chapters", { count: saved.length })} · ${bytes(size)}` : t("Nothing saved yet. The reader saves the next chapters as you read; you can also save chapters from a title's chapter list.")}
      </p>
    </Card>
  );
}

function ReadingAppsCard() {
  const { data: st, error } = useQuery({ queryKey: ["reading", "status"], queryFn: () => unwrap(api.GET("/api/v1/reading/status")) });
  const [app, setApp] = useState<App>("mihon");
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
  return (
    <>
      <Card title={t("Reading apps")}>
        <p className="mb-3 text-sm text-muted">{t("Read in Mihon, KMReader, Paperback or KOReader: they connect as your account and sync your progress.")}</p>
        <Tabs
          tabs={appTabs}
          value={app}
          onChange={setApp}
        />
        <div className="mt-4 text-sm">
          <Guide app={app} address={address} />
        </div>
        {app === "mihon" && (
          <div className="mt-5 rounded-lg border border-border bg-panel-2 p-4">
            <h3 className="text-sm font-medium">{t("Set up Mihon from a backup")}</h3>
            <p className="mt-1 text-sm text-muted">{t("Download your visible library and current progress with this server address already configured. The file contains a new device key; revoke that device below if the file is lost or replaced.")}</p>
            <Button className="mt-3" icon={<Download className="size-4" />} loading={exporting} onClick={exportMihon}>{t("Download Mihon setup backup")}</Button>
            <p className="mt-2 text-xs text-muted">{t("Install the Komga extension, then restore this file in Mihon under More → Backup and restore. Select library entries and source settings during restore.")}</p>
          </div>
        )}
        <div className="mt-4">
          <ProgressSyncPanel />
        </div>
      </Card>
      <DevicesCard />
    </>
  );
}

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
      <p className="mb-3 text-sm text-muted">{t("Read in Komga or Kavita with your own account? Link it and your progress there syncs with mangarr (and the other way).")}</p>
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

function InterfaceCard() {
  const {preferences,save,saving,error} = useUIPreferences();
  const toast=useToast();
  const { data: status } = useAuthStatus();
  const o = preferences.options ?? {};
  const set = (options: Partial<typeof o>) => void save({ options }).catch((e) => toast.fromError(e));
  const serverTheme = { dark: t("Dark"), light: t("Light"), system: t("Follow system") }[status?.appearance?.theme ?? "dark"];
  // sidebar items you can hide (Series and your account always stay)
  const hideable = [{ to: "/discover", label: t("Discover") }, { to: "/updates", label: t("Updates") }, { to: "/requests", label: t("Requests") }];
  const hidden = o.hiddenNav ?? [];
  return (
    <Card title={t("Interface")}>
      <div className="flex flex-col gap-5">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label={t("Interface language")}>
            <Select disabled={saving} value={preferences.locale} onChange={(e) => { void save({ locale: e.target.value as typeof preferences.locale }).catch((e) => toast.fromError(e)); }}>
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
          <Field label={t("Start page")}>
            <Select value={o.startPage ?? ""} onChange={(e) => set({ startPage: e.target.value as typeof o.startPage })}>
              <option value="">{t("Server's default")}</option>
              <StartPageOptions />
            </Select>
          </Field>
        </div>
        <Field label={t("Accent colour")}>
          <AccentPicker value={o.accent ?? ""} onChange={(accent) => set({ accent })} defaultLabel={t("Server's")} />
        </Field>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-medium">{t("Sidebar")}</span>
          {hideable.map((item) => (
            <Switch key={item.to} checked={!hidden.includes(item.to)} onChange={(on) => set({ hiddenNav: on ? hidden.filter((x) => x !== item.to) : [...hidden, item.to] })} label={item.label} />
          ))}
          <Switch checked={!!o.sidebarCollapsed} onChange={(v) => { try { localStorage.removeItem("mangarr:nav-collapsed"); } catch { /* private mode */ } set({ sidebarCollapsed: v }); }} label={t("Start collapsed")} />
          <p className="text-sm text-muted">{t("Saved to your account, so it follows you to other devices.")}</p>
        </div>
        <div>
          <Switch disabled={saving} checked={o.otherLanguageChapters ?? true} onChange={(v) => set({ otherLanguageChapters: v })} label={t("Show chapters from other languages")} />
          <p className="mt-1 text-sm text-muted">{t("When a title has several language editions, chapters only another edition has appear in the list with a language tag.")}</p>
        </div>
        {error ? <div role="alert"><ErrorBox error={t("Could not save preferences")} /></div> : null}
      </div>
    </Card>
  );
}
