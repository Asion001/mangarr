import { label, t as tr, t } from "../../lib/i18n/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Link2, LogOut, Pencil, Plus, Trash2, UserPlus } from "lucide-react";
import clsx from "clsx";
import { api, basePath, unwrap, type S } from "../../api/client";
import { useTags, useUsers } from "../../api/queries";
import { Badge, Button, Card, Confirm, EmptyState, ErrorBox, Field, IconButton, Input, Loading, Modal, Select, Switch, Tabs } from "../../components/ui";
import { DataList } from "../../components/list/DataList";
import { useDocumentTitle } from "../../lib/documentTitle";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useAccount } from "../../lib/account";
import { dateTime, relative } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { useListParam } from "../../lib/urlState";
import { ProgressSyncPanel } from "./ProgressSync";
import { MemberLibraries } from "../../components/LibraryAccess";

type User = S["UserView"];
type Group = S["GroupView"];
type Invite = S["InviteView"];
type Tab = "users" | "groups" | "invites";

const useGroups = () => useQuery({ queryKey: ["users", "groups"], queryFn: () => unwrap(api.GET("/api/v1/groups")) });
const usePermissions = () => useQuery({ queryKey: ["permissions"], queryFn: () => unwrap(api.GET("/api/v1/permissions")), staleTime: Infinity });

export function UsersPage() {
  const [tabParam, setTab] = useListParam("tab", "users");
  const tab = tabParam as Tab;
  useDocumentTitle(t("Users & groups"));
  return (
    <>
      <Tabs
        tabs={[
          { value: "users", label: "Users" },
          { value: "groups", label: "Groups" },
          { value: "invites", label: "Invite links" },
        ]}
        value={tab}
        onChange={setTab}
      />
      <div className="mt-4">
        {tab === "users" && <UsersTab />}
        {tab === "groups" && <GroupsTab />}
        {tab === "invites" && <InvitesTab />}
      </div>
    </>
  );
}

/** signedIn counts where someone is signed in: browsers and reading apps. */
function signedIn(u: User): string {
  const n = u.sessions + u.devices;
  return n === 0 ? t("nowhere") : n === 1 ? t("1 device") : t("{count} devices", { count: n });
}

function UsersTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const { account } = useAccount();
  const { data, isLoading, error } = useUsers();
  const [editing, setEditing] = useState<User | null>(null);
  const [creating, setCreating] = useState(false);
  const [password, setPassword] = useState<User | null>(null);
  const [deleting, setDeleting] = useState<User | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["users"] });
  const signout = async (u: User) => {
    try {
      await unwrap(api.POST("/api/v1/users/{id}/signout", { params: { path: { id: u.id } } }));
      toast.success(t("{name} was signed out", { name: u.username }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const remove = async () => {
    if (!deleting) return;
    try {
      await unwrap(api.DELETE("/api/v1/users/{id}", { params: { path: { id: deleting.id } } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
    setDeleting(null);
  };
  const columns: Column<User>[] = [
    {
      id: "user", label: t("User"), text: (u) => u.displayName || u.username, sort: (u) => u.displayName || u.username,
      cell: (u) => (
        <span className={clsx("flex items-center gap-2.5", u.disabled && "opacity-60")}>
          <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-panel-2 text-xs font-semibold uppercase text-muted">{(u.displayName || u.username).slice(0, 1)}</span>
          <span className="min-w-0">
            <span className="block">{u.displayName || u.username} {u.disabled && <Badge tone="warn">{t("disabled")}</Badge>}</span>
            {u.displayName && <span className="block text-xs font-normal text-muted">{u.username}</span>}
          </span>
        </span>
      ),
    },
    { id: "group", label: t("Group"), text: (u) => (u.disabled ? `${u.group}, ${t("disabled")}` : u.group), sort: (u) => u.group, cell: (u) => <Badge tone="info">{u.group}</Badge> },
    { id: "read", label: t("Chapters read"), text: (u) => u.finished.toLocaleString(), sort: (u) => u.finished, desc: true, right: true },
    { id: "signin", label: t("Last sign-in"), text: (u) => (u.lastLoginAt ? t("signed in {when}", { when: relative(u.lastLoginAt) }) : t("never signed in")), cell: (u) => (u.lastLoginAt ? relative(u.lastLoginAt) : t("never")), sort: (u) => u.lastLoginAt, desc: true, className: "whitespace-nowrap text-muted" },
    { id: "devices", label: t("Signed in on"), text: (u) => signedIn(u), sort: (u) => u.sessions + u.devices, desc: true, className: "text-muted" },
    { id: "username", label: t("Username"), text: (u) => u.username, sort: (u) => u.username },
    { id: "apps", label: t("Reading apps"), text: (u) => String(u.devices), sort: (u) => u.devices, desc: true, right: true },
    { id: "cleanup", label: t("Counts for cleanup"), text: (u) => (u.countForCleanup ? t("Yes") : ""), sort: (u) => Number(u.countForCleanup), desc: true },
    { id: "off", label: t("Switched off"), text: (u) => (u.disabled ? t("Yes") : ""), sort: (u) => Number(u.disabled), desc: true },
    { id: "added", label: t("Added"), text: (u) => relative(u.createdAt), sort: (u) => u.createdAt, desc: true, className: "whitespace-nowrap text-muted" },
  ];
  const view = useListView<User>({ id: "users", param: "", columns, shown: ["group", "read", "signin", "devices"], phoneShown: ["group", "signin"] });
  const source = useLocalList(view, { rows: data, rowKey: (u) => String(u.id), loading: isLoading, error });
  return (
    <>
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        rowKey={(u) => String(u.id)}
        label={t("Users")}
        intro={t("Everyone reads the same library, with their own progress.")}
        count={(n) => t("{count} users", { count: n })}
        pageActions={[{ label: t("Add user"), icon: <UserPlus />, main: true, primary: true, run: () => setCreating(true) }]}
        actions={(u) => [
          { label: t("Edit"), icon: <Pencil />, main: true, run: () => setEditing(u) },
          { label: t("Set password"), icon: <KeyRound />, run: () => setPassword(u) },
          { label: t("Sign out everywhere"), icon: <LogOut />, run: () => signout(u) },
          ...(u.id !== account?.id ? [{ label: t("Delete user"), icon: <Trash2 />, danger: true, run: () => setDeleting(u) }] : []),
        ]}
        empty={null}
      />
      {creating && <UserModal onClose={() => setCreating(false)} />}
      {editing && <UserModal user={editing} onClose={() => setEditing(null)} />}
      {password && <PasswordModal user={password} onClose={() => setPassword(null)} />}
      <Confirm
        open={!!deleting}
        title={t("Delete user")}
        danger
        confirmLabel={t("Delete")}
        message={t("Delete {name}? Their reading progress ({count} chapters read) is deleted with them.", { name: deleting?.username ?? "", count: deleting?.finished ?? 0 })}
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

function UserModal({ user, onClose }: { user?: User; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: groups } = useGroups();
  const { account } = useAccount();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [groupId, setGroupId] = useState(user?.groupId ?? 0);
  const [countForCleanup, setCountForCleanup] = useState(user?.countForCleanup ?? false);
  const [disabled, setDisabled] = useState(user?.disabled ?? false);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      if (user) {
        await unwrap(api.PUT("/api/v1/users/{id}", { params: { path: { id: user.id } }, body: { displayName, groupId, countForCleanup, disabled } }));
      } else {
        await unwrap(api.POST("/api/v1/users", { body: { username, password, displayName: displayName || undefined, groupId: groupId || undefined } }));
      }
      qc.invalidateQueries({ queryKey: ["users"] });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={user ? t("Edit {name}", { name: user.username }) : tr("Add a user")}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" loading={saving} onClick={save}>{t("Save")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!user && (
          <>
            <Field label={t("Username")}>
              <Input autoFocus autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
            </Field>
            <Field label={t("Password")} help={t("At least 8 characters. They can change it under My account.")}>
              <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          </>
        )}
        <Field label={t("Name to show")} help={t("Optional.")}>
          <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <Field label={t("Group")}>
          <Select value={groupId} onChange={(e) => setGroupId(Number(e.target.value))}>
            {!user && <option value={0}>{t("Users")}</option>}
            {groups
              ?.filter((g) => user || g.builtin !== "users")
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
          </Select>
        </Field>
        {user && (
          <>
            <Switch checked={countForCleanup} onChange={setCountForCleanup} label={t("Counts for cleanup")} />
            {user.id !== account?.id && <Switch checked={disabled} onChange={setDisabled} label={t("Disabled (can't sign in)")} />}
            <ProgressSyncPanel userId={user.id} />
            <LibrariesSection name={user.displayName || user.username} groupId={user.groupId} userId={user.id} groups={groups} />
          </>
        )}
        {error !== null && <ErrorBox error={error} />}
      </div>
    </Modal>
  );
}

/** LibrariesSection lists the libraries a group or user sees (editors and admins see them all). */
function LibrariesSection({ name, groupId, userId, groups }: { name: string; groupId: number; userId?: number; groups?: Group[] }) {
  const group = groups?.find((g) => g.id === groupId);
  const seesAll = group && (group.builtin === "admins" || ["admin", "library.manage", "library.edit"].some((p) => group.permissions.includes(p)));
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t("Libraries")}</h3>
      {seesAll ? <p className="text-sm text-muted">{t("Sees every library: the group edits the library.")}</p> : <MemberLibraries groupId={groupId} userId={userId} name={name} />}
    </div>
  );
}

function PasswordModal({ user, onClose }: { user: User; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const save = async () => {
    try {
      await unwrap(api.POST("/api/v1/users/{id}/password", { params: { path: { id: user.id } }, body: { password } }));
      toast.success(t("Password set for {name}", { name: user.username }), tr("They were signed out everywhere"));
      onClose();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t("Set {name}'s password", { name: user.username })}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" disabled={password.length < 8} onClick={save}>{t("Set password")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("New password")} help={t("At least 8 characters.")}>
          <Input type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error !== null && <ErrorBox error={error} />}
      </div>
    </Modal>
  );
}

function GroupsTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading, error } = useGroups();
  const { data: perms } = usePermissions();
  const { data: tags } = useTags();
  const [editing, setEditing] = useState<Group | "new" | null>(null);
  const [deleting, setDeleting] = useState<Group | null>(null);
  const tagName = (id: number) => tags?.find((t) => t.id === id)?.label ?? `#${id}`;
  const permName = (k: string) => perms?.find((p) => p.key === k)?.label ?? k;
  const remove = async () => {
    if (!deleting) return;
    try {
      await unwrap(api.DELETE("/api/v1/groups/{id}", { params: { path: { id: deleting.id } } }));
      qc.invalidateQueries({ queryKey: ["users"] });
    } catch (e) {
      toast.fromError(e);
    }
    setDeleting(null);
  };
  return (
    <>
      <div className="mb-3 flex justify-end">
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing("new")}>{t("Add group")}</Button>
      </div>
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      <div className="grid gap-3 md:grid-cols-2">
        {data?.map((g) => {
          const limited = g.includeTags.length > 0 || g.excludeTags.length > 0;
          return (
            <Card
              key={g.id}
              title={
                <span className="flex items-center gap-2">
                  {g.name} {g.builtin && <Badge>{t("built-in")}</Badge>} <span className="text-xs font-normal text-muted">{g.members}{" " + t("member")}{g.members === 1 ? "" : tr("s")}</span>
                </span>
              }
              actions={
                <div className="flex">
                  <IconButton title={t("Edit")} onClick={() => setEditing(g)}>
                    <Pencil className="size-4" />
                  </IconButton>
                  {!g.builtin && (
                    <IconButton title={t("Delete")} onClick={() => setDeleting(g)}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  )}
                </div>
              }
            >
              <div className="flex flex-col gap-2 text-sm">
                <div className="flex flex-wrap gap-1.5">
                  {g.permissions.length === 0 && <span className="text-muted">{t("Read only")}</span>}
                  {g.permissions.map((p) => (
                    <Badge key={p} tone={p === "admin" ? "accent" : "default"}>
                      {permName(p)}
                    </Badge>
                  ))}
                </div>
                <div className="text-xs text-muted">
                  {!limited
                    ? tr("Sees every series")
                    : [
                        g.includeTags.length > 0 && t("only tagged {tags}", { tags: g.includeTags.map(tagName).join(` ${t("or")} `) }),
                        g.excludeTags.length > 0 && t("never tagged {tags}", { tags: g.excludeTags.map(tagName).join(", ") }),
                      ]
                        .filter(Boolean)
                        .join("; ")}
                  {g.autoApproveRequests && tr(" · requests are added without approval")}
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      {editing && <GroupModal group={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      <Confirm
        open={!!deleting}
        title={t("Delete group")}
        danger
        confirmLabel={t("Delete")}
        message={t("Delete {name}? Its members move to Users.", { name: deleting?.name ?? "" })}
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

function Chips<T extends number | string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T[]; onChange: (v: T[]) => void }) {
  if (options.length === 0) return <span className="text-sm text-muted">{t("None yet")}</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button
            key={String(o.value)}
            type="button"
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value])}
            className={clsx("rounded-full border px-2.5 py-0.5 text-xs", on ? "border-accent bg-accent/15 text-accent-2" : "border-border text-muted hover:text-fg")}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** The permission groups of the group editor, in order. */
const permissionSections: { title: string; keys: string[] }[] = [
  { title: "Requests", keys: ["requests.create", "requests.manage"] },
  { title: "Library", keys: ["library.add", "library.edit", "library.delete"] },
  { title: "Downloads", keys: ["activity.view", "queue.manage"] },
  { title: "Reading outside the browser", keys: ["apps", "download"] },
];

/** Presets fill the permissions in one go; the boxes fine-tune them. */
const presets: { name: string; permissions: string[] }[] = [
  { name: "Reader", permissions: ["apps", "download"] },
  { name: "Requester", permissions: ["requests.create", "apps", "download"] },
  { name: "Curator", permissions: ["requests.create", "library.add", "activity.view", "apps", "download"] },
  { name: "Manager", permissions: ["requests.create", "requests.manage", "library.add", "library.edit", "library.delete", "activity.view", "queue.manage", "apps", "download"] },
];

/** expandPermissions spells "Manage the library" out as its parts. */
function expandPermissions(perms: string[]): string[] {
  if (!perms.includes("library.manage")) return perms;
  const parts = ["library.add", "library.edit", "library.delete", "queue.manage", "activity.view", "requests.manage"];
  return [...new Set([...perms.filter((p) => p !== "library.manage"), ...parts])];
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

function GroupModal({ group, onClose }: { group?: Group; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: perms } = usePermissions();
  const { data: tags } = useTags();
  const [name, setName] = useState(group?.name ?? "");
  const [permissions, setPermissions] = useState<string[]>(expandPermissions(group?.permissions ?? ["requests.create", "apps", "download"]));
  const preset = presets.find((p) => sameSet(p.permissions, permissions))?.name ?? "";
  const toggle = (key: string, on: boolean) => {
    let next = on ? [...permissions, key] : permissions.filter((x) => x !== key);
    // managing the queue includes seeing it
    if (key === "queue.manage" && on) next = [...new Set([...next, "activity.view"])];
    if (key === "activity.view" && !on) next = next.filter((x) => x !== "queue.manage");
    setPermissions(next);
  };
  const [includeTags, setInclude] = useState<number[]>(group?.includeTags ?? []);
  const [excludeTags, setExclude] = useState<number[]>(group?.excludeTags ?? []);
  const [autoApprove, setAutoApprove] = useState(group?.autoApproveRequests ?? false);
  const [blocked, setBlocked] = useState<string[]>(group?.blockedGenres ?? []);
  const [genreDraft, setGenreDraft] = useState("");
  const addGenre = () => {
    const g = genreDraft.trim();
    if (g && !blocked.some((x) => x.toLowerCase() === g.toLowerCase())) setBlocked([...blocked, g]);
    setGenreDraft("");
  };
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const admins = group?.builtin === "admins";
  const tagOptions = (tags ?? []).map((t) => ({ value: t.id, label: t.label }));
  const save = async () => {
    setSaving(true);
    setError(null);
    const body = { name, permissions, includeTags, excludeTags, autoApproveRequests: autoApprove, blockedGenres: blocked };
    try {
      if (group) await unwrap(api.PUT("/api/v1/groups/{id}", { params: { path: { id: group.id } }, body }));
      else await unwrap(api.POST("/api/v1/groups", { body }));
      qc.invalidateQueries({ queryKey: ["users"] });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={group ? t("Edit {name}", { name: group.name }) : tr("Add a group")}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" loading={saving} disabled={!name.trim()} onClick={save}>{t("Save")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={t("Name")}>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {admins ? (
          <p className="text-sm text-muted">{t("Admins can do everything and see every series.")}</p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("Start from a preset")}</span>
              <div role="radiogroup" aria-label={t("Preset")} className="flex flex-wrap items-center gap-2">
                {presets.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    role="radio"
                    aria-checked={preset === p.name}
                    onClick={() => setPermissions(p.permissions)}
                    className={clsx("min-h-10 rounded-full border px-4 text-sm", preset === p.name ? "border-accent bg-accent/15 font-semibold text-fg" : "border-border text-muted hover:text-fg")}
                  >
                    {label(p.name)}
                  </button>
                ))}
                {!preset && <Badge>{t("Custom")}</Badge>}
              </div>
            </div>
            <Field label={t("Members can")} help={t("Everyone can read the series their group sees and keep their own progress.")}>
              <div className="grid gap-3 sm:grid-cols-2">
                {permissionSections.map((section) => (
                  <fieldset key={section.title} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                    <legend className="px-1 text-sm font-semibold">{label(section.title)}</legend>
                    {section.keys.map((key) => perms?.find((p) => p.key === key)).filter((p) => !!p).map((p) => (
                      <label key={p.key} className="flex items-start gap-2 text-sm">
                        <input type="checkbox" className="mt-1" checked={permissions.includes(p.key)} onChange={(e) => toggle(p.key, e.target.checked)} />
                        <span>
                          <span className="font-medium">{label(p.label)}</span>
                          <span className="block text-muted">{label(p.description)}</span>
                        </span>
                      </label>
                    ))}
                    {section.title === "Requests" && (
                      <Switch checked={autoApprove} onChange={setAutoApprove} label={t("Add members' requests without approval (when a source is found automatically)")} />
                    )}
                  </fieldset>
                ))}
              </div>
            </Field>
            <Field label={t("Always hide these genres and tags")}>
              <div className="flex flex-col gap-2">
                {blocked.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {blocked.map((g) => (
                      <span key={g} className="inline-flex items-center gap-1 rounded-full border border-err/40 bg-err/10 py-1 pl-3 pr-1 text-sm">
                        {g}
                        <IconButton title={t("Remove {name}", { name: g })} onClick={() => setBlocked(blocked.filter((x) => x !== g))}>×</IconButton>
                      </span>
                    ))}
                  </div>
                )}
                <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), addGenre())}>
                  <Input list="group-hidden-genres" value={genreDraft} onChange={(e) => setGenreDraft(e.target.value)} placeholder={t("e.g. Hentai")} aria-label={t("Genre or tag to hide")} />
                  <datalist id="group-hidden-genres">
                    {["Hentai", "Ecchi", "Smut", "Erotica", "Gore", "Yaoi", "Yuri"].map((g) => <option key={g} value={g} />)}
                  </datalist>
                  <Button type="submit" disabled={!genreDraft.trim()}>{t("Add")}</Button>
                </form>
              </div>
            </Field>
            <Field label={t("Only series tagged")} help={t("Members see series with any of these tags. None selected: every series.")}>
              <Chips options={tagOptions} value={includeTags} onChange={setInclude} />
            </Field>
            <Field label={t("Never series tagged")} help={t("Hide series with these tags, e.g. an nsfw tag.")}>
              <Chips options={tagOptions} value={excludeTags} onChange={setExclude} />
            </Field>
            {group ? (
              <LibrariesSection name={group.name} groupId={group.id} groups={[{ ...group, permissions }]} />
            ) : (
              <Field label={t("Libraries")}>
                <p className="text-sm text-muted">{t("Save the group first to choose its libraries.")}</p>
              </Field>
            )}
          </>
        )}
        {error !== null && <ErrorBox error={error} />}
      </div>
    </Modal>
  );
}

function InvitesTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading, error } = useQuery({ queryKey: ["users", "invites"], queryFn: () => unwrap(api.GET("/api/v1/invites")) });
  const { data: users } = useUsers();
  const by = (i: Invite) => {
    const u = users?.find((x) => x.id === i.createdBy);
    return u ? u.displayName || u.username : "";
  };
  const [creating, setCreating] = useState(false);
  const remove = async (inv: Invite) => {
    try {
      await unwrap(api.DELETE("/api/v1/invites/{id}", { params: { path: { id: inv.id } } }));
      qc.invalidateQueries({ queryKey: ["users", "invites"] });
    } catch (e) {
      toast.fromError(e);
    }
  };
  const columns: Column<Invite>[] = [
    { id: "for", label: t("For"), text: (i) => i.note || t("No note"), sort: (i) => i.note, cell: (i) => <span className={clsx(!i.active && "opacity-60")}>{i.note || <span className="text-muted">{t("No note")}</span>}</span> },
    { id: "group", label: t("Group"), text: (i) => i.group, sort: (i) => i.group, cell: (i) => <Badge tone="info">{i.group}</Badge> },
    { id: "used", label: t("Used"), text: (i) => t("used {uses} of {max}", { uses: i.uses, max: i.maxUses }), cell: (i) => `${i.uses} / ${i.maxUses}`, sort: (i) => i.uses, desc: true, className: "whitespace-nowrap" },
    { id: "expires", label: t("Expires"), text: (i) => (i.expiresAt ? t("until {time}", { time: dateTime(i.expiresAt) }) : t("never expires")), cell: (i) => (i.expiresAt ? dateTime(i.expiresAt) : t("never")), sort: (i) => i.expiresAt, className: "whitespace-nowrap text-muted" },
    { id: "created", label: t("Created"), text: (i) => relative(i.createdAt), sort: (i) => i.createdAt, desc: true, className: "whitespace-nowrap text-muted" },
    { id: "works", label: t("Still works"), text: (i) => (i.active ? t("Yes") : t("No")), sort: (i) => Number(i.active), desc: true, cell: (i) => (i.active ? <Badge tone="ok">{t("Yes")}</Badge> : <Badge>{t("No")}</Badge>) },
    { id: "by", label: t("Created by"), text: (i) => by(i), sort: by },
  ];
  const view = useListView<Invite>({ id: "invites", param: "", columns, shown: ["group", "used", "expires", "created"], phoneShown: ["group", "used", "expires"] });
  const source = useLocalList(view, { rows: data, rowKey: (i) => String(i.id), loading: isLoading, error });
  return (
    <>
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        rowKey={(i) => String(i.id)}
        label={t("Invite links")}
        intro={t("Send a friend a link: they choose their own username and password.")}
        count={(n) => t("{count} invite links", { count: n })}
        pageActions={[{ label: t("Create invite link"), icon: <Link2 />, main: true, primary: true, run: () => setCreating(true) }]}
        actions={(i) => [{ label: t("Delete"), icon: <Trash2 />, danger: true, run: () => remove(i) }]}
        empty={<EmptyState title={t("No invite links yet")} />}
      />
      {creating && <InviteModal onClose={() => setCreating(false)} />}
    </>
  );
}

function InviteModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: groups } = useGroups();
  const [groupId, setGroupId] = useState(0);
  const [note, setNote] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const [expireDays, setExpireDays] = useState(7);
  const [link, setLink] = useState("");
  const [error, setError] = useState<unknown>(null);
  const create = async () => {
    try {
      const inv = await unwrap(api.POST("/api/v1/invites", { body: { groupId, note: note || undefined, maxUses, expireDays } }));
      setLink(`${window.location.origin}${basePath}/invite/${inv.token}`);
      qc.invalidateQueries({ queryKey: ["users", "invites"] });
    } catch (e) {
      setError(e);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(tr("Link copied"));
    } catch {
      toast.error(tr("Couldn't copy: select the link and copy it by hand"));
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      guard={!link}
      title={link ? tr("Invite link") : tr("Create an invite link")}
      footer={
        link ? (
          <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
        ) : (
          <>
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button variant="primary" onClick={create}>{t("Create link")}</Button>
          </>
        )
      }
    >
      {link ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm">{t("Send this link to") + " "}{note || tr("your friend")}{t(". It's only shown now.")}</p>
          <div className="flex gap-2">
            <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
            <Button icon={<Copy className="size-4" />} onClick={copy}>{t("Copy")}</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label={t("For")} help={t("A note for you, e.g. their name. They see it on the invite page.")}>
            <Input autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Field label={t("Group")}>
            <Select value={groupId} onChange={(e) => setGroupId(Number(e.target.value))}>
              <option value={0}>{t("Users")}</option>
              {groups
                ?.filter((g) => g.builtin !== "users")
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label={t("Accounts it can create")}>
              <Input type="number" min={1} max={100} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} />
            </Field>
            <Field label={t("Expires after (days)")} help={t("0 = never")}>
              <Input type="number" min={0} max={365} value={expireDays} onChange={(e) => setExpireDays(Number(e.target.value))} />
            </Field>
          </div>
          {error !== null && <ErrorBox error={error} />}
        </div>
      )}
    </Modal>
  );
}
