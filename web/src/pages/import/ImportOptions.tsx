import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { useProfiles, useRootFolders, useUsers } from "../../api/queries";
import { LibraryCards } from "../../components/LibraryPicker";
import { DataList } from "../../components/list/DataList";
import { Button, Card, Field, Modal, Select, Sheet, Switch } from "../../components/ui";
import { getLocale, t } from "../../lib/i18n/core";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useMedia } from "../../lib/media";
import { useToast } from "../../lib/toast";

type Import = S["ImportResource"];
type Options = S["ImportOptions"];
type Rule = S["ImportCategory"];

/** Group is a few options that belong together: how they are set now, and their controls. */
type Group = { id: string; label: string; value: string; details: string[]; body: ReactNode };

const lowerFirst = (s: string) => s.slice(0, 1).toLocaleLowerCase(getLocale()) + s.slice(1);
const titles = (n: number) => (n === 1 ? t("1 title") : t("{count} titles", { count: n.toLocaleString() }));
const rowCls = "flex min-h-15 w-full items-center gap-3 py-2 pl-4 pr-3 text-left active:bg-panel-2";

/** ImportOptions says how an import is set up and changes it: what applies to all of it, then each list. A finished import folds it away. */
export function ImportOptions({ imp, disabled, finished, onSaved }: { imp: Import; disabled: boolean; finished: boolean; onSaved: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [o, setO] = useState<Options>(imp.options);
  useEffect(() => setO(imp.options), [imp.options]);
  const save = async (next: Options) => {
    setO(next);
    try {
      await unwrap(api.PUT("/api/v1/imports/{id}/options", { params: { path: { id: imp.id } }, body: next }));
      onSaved();
    } catch (e) {
      setO(imp.options);
      toast.fromError(e, t("Couldn't save options"));
    }
  };
  const parts = (
    <>
      <OptionGroups imp={imp} o={o} save={save} disabled={disabled} />
      {/* an import of requests read nothing: its lists are who asked */}
      {imp.info.categories.length > 0 && imp.format !== "requests" && <ImportLists imp={imp} o={o} save={save} disabled={disabled} />}
    </>
  );
  if (!finished) return parts;
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${rowCls} mb-4 rounded-lg border border-border bg-panel hover:bg-panel-2`}>
        <span className="min-w-0 flex-1">
          <span className="block font-medium max-md:text-base">{t("Import options")}</span>
          <span className="block text-sm text-muted">{t("Used for this import. Open to see or change them.")}</span>
        </span>
        {open ? <ChevronDown aria-hidden className="size-5 shrink-0 text-muted" /> : <ChevronRight aria-hidden className="size-5 shrink-0 text-muted" />}
      </button>
      {open && parts}
    </>
  );
}

type Props = { imp: Import; o: Options; save: (o: Options) => Promise<void>; disabled: boolean };

function useGroups({ imp, o, save, disabled }: Props): Group[] {
  const { data: roots } = useRootFolders();
  const { data: profiles } = useProfiles();
  const { data: users } = useUsers();
  const set = <K extends keyof Options>(k: K, v: Options[K]) => void save({ ...o, [k]: v });
  const account = imp.format === "account";
  const requests = imp.format === "requests";
  const profile = profiles?.find((p) => p.id === o.profileId) ?? profiles?.find((p) => p.isDefault);
  const user = users?.find((u) => u.id === o.userId);
  const monitors = { unread: t("From the first unread chapter"), all: t("All chapters"), future: t("Only new chapters"), none: t("Nothing"), keep: "" };
  const news = o.monitorNew === "all";

  const groups: Group[] = [
    {
      id: "library", label: t("Library and profile"),
      value: roots?.find((r) => r.id === o.rootFolderId)?.name ?? (roots ? t("No library chosen") : ""),
      details: profile ? [t("{name} profile", { name: profile.name })] : [],
      body: (
        <>
          <LibraryCards value={o.rootFolderId} disabled={disabled} onChange={(id) => set("rootFolderId", id)} />
          <Field label={t("Profile")}>
            <Select disabled={disabled} value={profile?.id ?? 0} onChange={(e) => set("profileId", Number(e.target.value))}>
              {profiles?.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isDefault ? t(" (default)") : ""}</option>)}
            </Select>
          </Field>
        </>
      ),
    },
    {
      id: "chapters", label: t("Chapters"),
      value: monitors[o.monitor],
      details: [
        o.monitor === "none" || o.monitor === "future"
          ? news ? t("New ones are monitored") : t("New ones are not monitored")
          : o.searchMissing
            ? news ? t("Downloaded right away, new ones too") : t("Downloaded right away, without new ones")
            : news ? t("Not downloaded yet, new ones are monitored") : t("Not downloaded yet, new ones are not monitored"),
      ],
      body: (
        <>
          <Field label={t("Monitor")} help={t("From the first unread: chapters after the last one you read are downloaded.")}>
            <Select disabled={disabled} value={o.monitor} onChange={(e) => set("monitor", e.target.value as Options["monitor"])}>
              {(["unread", "all", "future", "none"] as const).map((m) => <option key={m} value={m}>{monitors[m]}</option>)}
            </Select>
          </Field>
          <Switch row disabled={disabled} checked={o.searchMissing} onChange={(v) => set("searchMissing", v)} label={t("Download monitored chapters right away")} />
          <Switch row disabled={disabled} checked={news} onChange={(v) => set("monitorNew", v ? "all" : "none")} label={t("Monitor new chapters")} />
        </>
      ),
    },
  ];
  if (requests) {
    groups.push({
      id: "requesters", label: t("Requesters"),
      value: o.tellRequesters ? t("Told once, with a list") : t("Not told"),
      details: [],
      body: <Switch row disabled={disabled} checked={!!o.tellRequesters} onChange={(v) => set("tellRequesters", v)} label={t("Tell requesters once, with a list")} />,
    });
    return groups;
  }
  groups.push(
    {
      id: "progress", label: t("Reading progress"),
      value: !o.readState ? t("Not imported") : t("Goes to {name}", { name: user ? user.displayName || user.username : lowerFirst(t("The first administrator")) }),
      details: o.readState && o.pushProgress ? [t("Marked read in Komga and Kavita")] : [],
      body: (
        <>
          <Switch row disabled={disabled} checked={o.readState} onChange={(v) => set("readState", v)} label={t("Import read chapters")} />
          {o.readState && (
            <>
              <Field label={t("Whose progress")} help={imp.requestedBy ? t("The user who asked for this import gets the progress.") : undefined}>
                <Select value={o.userId} disabled={disabled || !!imp.requestedBy} onChange={(e) => set("userId", Number(e.target.value))}>
                  {!o.userId && <option value={0}>{t("The first administrator")}</option>}
                  {users?.map((u) => <option key={u.id} value={u.id}>{u.displayName || u.username}</option>)}
                </Select>
              </Field>
              <Switch row disabled={disabled} checked={o.pushProgress} onChange={(v) => set("pushProgress", v)} label={t("Mark them read in Komga/Kavita once downloaded")} />
            </>
          )}
        </>
      ),
    },
    {
      id: "matching", label: t("Matching and tags"),
      value: o.matchMetadata ? t("Metadata linked") : t("Metadata not linked"),
      details: [
        o.categoryTags ? (account ? t("Tagged with their lists") : t("Tagged with their categories")) : t("No tags"),
        ...(!account && o.onlyFavorites ? [t("Only library manga (not history)")] : []),
      ],
      body: (
        <>
          <Switch row disabled={disabled} checked={o.matchMetadata} onChange={(v) => set("matchMetadata", v)} label={t("Link metadata (tracker ids, titles)")} />
          <Switch row disabled={disabled} checked={o.categoryTags} onChange={(v) => set("categoryTags", v)} label={account ? t("Tag series with their lists") : t("Tag series with their categories")} />
          {!account && (
            <>
              <Switch row disabled={disabled} checked={o.onlyFavorites} onChange={(v) => set("onlyFavorites", v)} label={t("Only library manga (not history)")} />
              <Switch row disabled={disabled} checked={o.findByTitle} onChange={(v) => set("findByTitle", v)} label={t("Search by title when a source can't be matched")} />
              <Switch row disabled={disabled} checked={o.blockScanlators} onChange={(v) => set("blockScanlators", v)} label={t("Keep excluded scanlators blocked")} />
            </>
          )}
        </>
      ),
    },
  );
  return groups;
}

/** OptionGroups are short rows that each open a sheet on a phone, and one card with a dialog on anything wider. */
function OptionGroups(props: Props) {
  const wide = useMedia("(min-width: 768px)");
  const groups = useGroups(props);
  const [opened, setOpened] = useState("");
  const close = () => setOpened("");
  if (wide) {
    return (
      <>
        <Card title={t("Import options")} actions={<Button size="sm" disabled={props.disabled} onClick={() => setOpened("all")}>{t("Change")}</Button>}>
          <dl className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            {groups.map((g) => (
              <div key={g.id} className="min-w-0 text-sm">
                <dt className="text-muted">{g.label}</dt>
                <dd className="mt-0.5"><span className="block font-medium">{g.value}</span>{g.details.map((d) => <span key={d} className="block text-muted">{d}</span>)}</dd>
              </div>
            ))}
          </dl>
        </Card>
        {/* every change is saved as it is made, so closing loses nothing */}
        <Modal open={!!opened} guard={false} size="lg" title={t("Import options")} onClose={close} footer={<Button variant="primary" onClick={close}>{t("Done")}</Button>}>
          <div className="divide-y divide-border">
            {groups.map((g) => (
              <section key={g.id} aria-label={g.label} className="flex flex-col gap-3 py-5 first:pt-0 last:pb-0">
                <h3 className="text-sm font-semibold">{g.label}</h3>
                {g.body}
              </section>
            ))}
          </div>
        </Modal>
      </>
    );
  }
  const group = groups.find((g) => g.id === opened);
  return (
    <section>
      <h2 className="mb-2 font-semibold">{t("Import options")}</h2>
      <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-panel">
        {groups.map((g) => (
          <button key={g.id} type="button" aria-haspopup="dialog" onClick={() => setOpened(g.id)} className={rowCls}>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-medium leading-6">{g.label}</span>
              <span className="line-clamp-2 text-sm text-muted">{[g.value, ...g.details.map((d) => (g.id === "library" ? d : lowerFirst(d)))].filter(Boolean).join(", ")}</span>
            </span>
            <ChevronRight aria-hidden className="size-5 shrink-0 text-muted" />
          </button>
        ))}
      </div>
      {group && (
        <Sheet title={group.label} onClose={close} footer={<Button variant="primary" className="h-12! text-base!" onClick={close}>{t("Done")}</Button>}>
          <div className="flex flex-col gap-3">{group.body}</div>
        </Sheet>
      )}
    </section>
  );
}

/** ImportLists says which of the lists come over, and where each goes when not to the import's own library. */
function ImportLists({ imp, o, save, disabled }: Props) {
  const { data: roots } = useRootFolders();
  const { data: profiles } = useProfiles();
  // the same list ImportEntries shows: it says how long each list is
  const entries = useQuery({
    queryKey: ["import-entries", imp.id],
    queryFn: async () => (await unwrap(api.GET("/api/v1/imports/{id}/entries", { params: { path: { id: imp.id }, query: { pageSize: 20000 } } }))).items ?? [],
  });
  const sizes = new Map<string, number>();
  for (const e of entries.data ?? []) for (const c of e.data.categories ?? []) sizes.set(c, (sizes.get(c) ?? 0) + 1);
  const rule = (c: string): Rule => o.categories?.[c] ?? {};
  const setRule = (c: string, patch: Partial<Rule>) => void save({ ...o, categories: { ...(o.categories ?? {}), [c]: { ...rule(c), ...patch } } });
  const root = (id?: number) => roots?.find((r) => r.id === id)?.name;
  const mainProfile = profiles?.find((p) => p.id === o.profileId) ?? profiles?.find((p) => p.isDefault);
  const library = (c: string) => root(rule(c).rootFolderId) ?? root(o.rootFolderId) ?? "";
  const profile = (c: string) => (profiles?.find((p) => p.id === rule(c).profileId) ?? mainProfile)?.name ?? "";

  const librarySelect = (c: string) => (
    <Select className="w-full min-w-36" aria-label={t("Library for {name}", { name: c })} disabled={disabled || rule(c).skip} value={rule(c).rootFolderId ?? 0} onChange={(e) => setRule(c, { rootFolderId: Number(e.target.value) })}>
      <option value={0}>{t("{name} (same as the import)", { name: root(o.rootFolderId) ?? t("not chosen") })}</option>
      {roots?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
    </Select>
  );
  const profileSelect = (c: string) => (
    <Select className="w-full min-w-36" aria-label={t("Profile for {name}", { name: c })} disabled={disabled || rule(c).skip} value={rule(c).profileId ?? 0} onChange={(e) => setRule(c, { profileId: Number(e.target.value) })}>
      <option value={0}>{mainProfile ? t("{name} (same as the import)", { name: mainProfile.name }) : t("Default profile")}</option>
      {profiles?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
  );
  const columns: Column<string>[] = [
    { id: "list", label: imp.format === "account" ? t("List") : t("Category"), text: (c) => c, sort: (c) => c.toLowerCase() },
    { id: "titles", label: t("Titles"), text: (c) => (entries.data ? (view.phone ? titles(sizes.get(c) ?? 0) : (sizes.get(c) ?? 0).toLocaleString()) : ""), sort: (c) => sizes.get(c) ?? 0, desc: true, alone: true, className: "whitespace-nowrap" },
    { id: "library", label: t("Library"), text: (c) => (rule(c).skip ? "" : library(c)), sort: (c) => library(c).toLowerCase(), cell: librarySelect },
    { id: "profile", label: t("Profile"), text: (c) => (rule(c).skip ? "" : profile(c)), sort: (c) => profile(c).toLowerCase(), cell: profileSelect },
    // a phone row has no switch, so it says which lists stay out
    { id: "import", label: t("Import"), text: (c) => (rule(c).skip ? lowerFirst(t("Not imported")) : ""), sort: (c) => (rule(c).skip ? 1 : 0), alone: true },
  ];
  const view = useListView<string>({ id: "import-lists", param: "", columns, shown: ["titles", "library", "profile"], phoneShown: ["titles", "library", "profile", "import"] });
  const source = useLocalList(view, { rows: imp.info.categories, rowKey: (c) => c });
  const label = imp.format === "account" ? t("Lists") : t("Categories");
  return (
    <DataList
      view={view}
      source={source}
      className="mt-6"
      search={false}
      fill={false}
      rowKey={(c) => c}
      label={label}
      section={{ title: label, note: view.phone ? undefined : t("Where each one goes, when not to the library above") }}
      count={titles}
      empty={null}
      lead={{ label: t("Import"), cell: (c) => <Switch checked={!rule(c).skip} disabled={disabled} onChange={(on) => setRule(c, { skip: !on })} label={<span className="sr-only">{t("Import {title}", { title: c })}</span>} /> }}
      rowSheet={(c, close) => (
        <div className="flex flex-col gap-4 pb-1 text-base">
          <Switch row checked={!rule(c).skip} disabled={disabled} onChange={(on) => setRule(c, { skip: !on })} label={imp.format === "account" ? t("Import this list") : t("Import this category")} />
          <Field label={t("Library")}>{librarySelect(c)}</Field>
          <Field label={t("Profile")}>{profileSelect(c)}</Field>
          <Button variant="primary" className="h-12! w-full text-base!" onClick={close}>{t("Done")}</Button>
        </div>
      )}
    />
  );
}
