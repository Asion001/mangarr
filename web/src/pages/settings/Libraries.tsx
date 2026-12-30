import { t as tr, t } from "../../lib/i18n/core";
import { useEffect, useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Globe, HardDrive, Lock, Pencil, Plus, Users, X } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { useRootFolders, useUsers } from "../../api/queries";
import { Badge, Button, EnvLock, ErrorBox, Field, Input, Loading, Modal, Switch } from "../../components/ui";
import { DataList } from "../../components/list/DataList";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { LanguageSelect } from "../../components/LanguageSelect";
import { AccessFields, accessEntries, languagesLabel, useGroupList, useLibraryAccess } from "../../components/LibraryAccess";
import { bytes, languageName, relative } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { Storages, StorageDialog, storageName, storagePrefix, useStorageSettings, useStorages, type StorageRow } from "./Storages";

type Row = S["RootFolderResource"];
type Entry = S["LibraryAccessEntry"];

const envOf = (r: Row) => (r.managedBy === "file" ? "storage.json" : "MANGARR_ROOT_FOLDERS");

/** LibraryPath shows where a library keeps its titles, with the language folder when it has one. */
function LibraryPath({ r }: { r: Pick<Row, "relativePath" | "languageFolders"> }) {
  const base = r.relativePath.replace(/\/+$/, "");
  return (
    <span className="font-mono text-xs text-muted">
      {base}/{r.languageFolders && <span className="text-accent-2">{"{language}"}/</span>}
    </span>
  );
}

/**
 * Libraries are the storages and, on them, the libraries: each a named
 * folder with the languages it takes and who sees it.
 */
export function Libraries() {
  const { data, isLoading, error } = useRootFolders();
  const { data: storageList } = useStorages();
  const { data: storageSettings } = useStorageSettings();
  const { data: overview } = useLibraryAccess();
  const { data: groups } = useGroupList();
  const { data: users } = useUsers();
  const locked = !!storageSettings?.locked;
  // the storage dialog: null closed, "new" adding one, a row editing it; then
  // is where a new storage goes once saved (the library editor)
  const [editingStorage, setEditingStorage] = useState<{ storage: StorageRow | null; then?: (id: number) => void } | null>(null);
  // the library editor: undefined closed, null a new library
  const [editing, setEditing] = useState<Row | null | undefined>(undefined);
  const rows = [...(data ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const primary = (storageList ?? []).find((s) => s.primary);
  const defaultName = primary ? storageName(primary) : tr("This server's disk");
  const who = (e: Entry) => {
    if (e.groupId) return groups?.find((g) => g.id === e.groupId)?.name ?? "—";
    const u = users?.find((x) => x.id === e.userId);
    return u ? u.displayName || u.username : "—";
  };
  const storageOf = (r: Row) => (storageList ?? []).find((x) => x.id === r.storageId);
  const counts = (r: Row) => overview?.libraries.find((l) => l.id === r.id)?.languages ?? [];
  const entriesOf = (r: Row) => (overview ? accessEntries(overview, r.id) : []);
  const languages = (r: Row) => (r.languages.length ? r.languages.map(languageName).join(", ") : t("Any language"));
  const readers = (r: Row) => (!r.restricted ? t("Everyone") : entriesOf(r).map(who).join(", ") || t("Nobody yet"));
  const space = (r: Row) => (!r.accessible ? (r.error ?? "") : r.objectStorage ? t("{size} used", { size: bytes(r.usedBytes) }) : r.freeSpace > 0 ? t("{size} free", { size: bytes(r.freeSpace) }) : "");
  const columns: Column<Row>[] = [
    {
      id: "library", label: t("Library"), text: (r) => r.name, sort: (r) => r.name,
      cell: (r) => (
        <>
          <span className="block">{r.name} {r.managedBy && <EnvLock env={envOf(r)} />}</span>
          <span className="block font-normal"><LibraryPath r={r} /></span>
        </>
      ),
    },
    {
      id: "storage", label: t("Storage"), text: (r) => storageOf(r)?.name ?? defaultName, sort: (r) => storageOf(r)?.name ?? defaultName,
      cell: (r) => <Badge tone={storageOf(r)?.kind === "s3" ? "info" : undefined}>{storageOf(r)?.name ?? defaultName}</Badge>,
    },
    {
      id: "languages", label: t("Languages"), text: languages, sort: languages,
      cell: (r) => (
        <>
          <span className="block">{languages(r)}</span>
          {counts(r).length > 0 && <span className="text-xs text-muted">{counts(r).slice(0, 4).map((c) => `${c.language} ${c.titles}`).join(", ")}</span>}
        </>
      ),
    },
    {
      id: "who", label: t("Who sees it"), text: readers, sort: (r) => Number(r.restricted),
      cell: (r) => (
        <>
          <span className="flex items-center gap-1.5">
            {r.restricted ? <Lock aria-hidden className="size-4 shrink-0 text-err" /> : <Globe aria-hidden className="size-4 shrink-0 text-ok" />}
            {readers(r)}
          </span>
          {r.restricted ? <span className="text-xs text-muted">{t("Hidden from everyone else")}</span>
            : entriesOf(r).length > 0 && <span className="text-xs text-muted">{entriesOf(r).map((e) => `${who(e)}: ${languagesLabel(e.languages)}`).join(", ")}</span>}
        </>
      ),
    },
    { id: "titles", label: t("Titles"), text: (r) => t("{count} titles", { count: r.seriesCount.toLocaleString() }), cell: (r) => r.seriesCount.toLocaleString(), sort: (r) => r.seriesCount, desc: true, right: true },
    {
      id: "space", label: t("Space"), text: space, className: "whitespace-nowrap", tone: (r) => (r.accessible ? undefined : "text-err"),
      cell: (r) => (!r.accessible ? <Badge tone="err">{r.error}</Badge> : <span title={r.objectStorage ? t("A bucket has no free space to measure: this is what its files take.") : undefined}>{space(r) || "—"}</span>),
    },
    { id: "folder", label: t("Folder"), text: (r) => r.path, sort: (r) => r.path, className: "font-mono text-xs" },
    { id: "free", label: t("Free space"), text: (r) => (r.freeSpace > 0 ? bytes(r.freeSpace) : ""), sort: (r) => r.freeSpace || undefined, right: true, className: "whitespace-nowrap" },
    { id: "perlang", label: t("Folder for each language"), text: (r) => (r.languageFolders ? t("Yes") : t("No")), sort: (r) => Number(r.languageFolders) },
    { id: "managed", label: t("Managed by"), text: (r) => (r.managedBy ? envOf(r) : ""), sort: (r) => r.managedBy },
    { id: "added", label: t("Added"), text: (r) => relative(r.createdAt), sort: (r) => r.createdAt, desc: true, className: "whitespace-nowrap text-muted" },
  ];
  const view = useListView<Row>({ id: "libraries", param: "", columns, shown: ["storage", "languages", "who", "titles", "space"], phoneShown: ["languages", "who", "titles"] });
  const source = useLocalList(view, { rows: data && rows, rowKey: (r) => String(r.id), loading: isLoading, error });
  return (
    <>
      <Storages onEdit={(s) => setEditingStorage({ storage: s })} />
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        className="mb-6"
        rowKey={(r) => String(r.id)}
        label={t("Libraries")}
        section={{ title: t("Libraries"), note: t("A library is a folder on a storage with the languages it takes and who sees it. Admins and people who can edit titles always see every library.") }}
        count={(n) => t("{count} libraries", { count: n })}
        pageActions={locked ? [] : [{ label: t("Add library"), icon: <Plus />, main: true, run: () => setEditing(null) }]}
        actions={(r) => [{ label: t("Edit"), icon: <Pencil />, main: true, run: () => setEditing(r) }]}
        empty={<p className="mb-6 text-sm text-muted">{t("No libraries yet. Add one to start adding titles.")}</p>}
      />
      {editing !== undefined && (
        <LibraryEditor
          library={editing}
          storages={storageList ?? []}
          defaultName={defaultName}
          locked={locked}
          onAddStorage={(then) => setEditingStorage({ storage: null, then })}
          onClose={() => setEditing(undefined)}
        />
      )}
      {editingStorage && (
        <StorageDialog
          storage={editingStorage.storage}
          onClose={() => setEditingStorage(null)}
          onSaved={(s) => {
            editingStorage.then?.(s.id);
            setEditingStorage(null);
          }}
        />
      )}
    </>
  );
}

/** LibraryEditor adds a library or changes one: its name, place, languages and who sees it. */
function LibraryEditor({
  library,
  storages,
  defaultName,
  locked,
  onAddStorage,
  onClose,
}: {
  library: Row | null;
  storages: StorageRow[];
  defaultName: string;
  locked: boolean;
  onAddStorage: (then: (id: number) => void) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: overview } = useLibraryAccess();
  const managed = !!library?.managedBy;
  const primary = storages.find((s) => s.primary);
  // the primary storage is the "" option: a library on it shows it picked
  const was = library?.storageId && library.storageId !== primary?.id ? String(library.storageId) : "";
  const [name, setName] = useState(library?.name ?? "");
  const [path, setPath] = useState(library?.relativePath ?? "");
  const [storage, setStorage] = useState(was);
  const [any, setAny] = useState(library ? library.languages.length === 0 : true);
  const [languages, setLanguages] = useState<string[]>(library?.languages ?? []);
  const [languageFolders, setLanguageFolders] = useState(library?.languageFolders ?? true);
  const [moveFiles, setMoveFiles] = useState(true);
  const [restricted, setRestricted] = useState(library?.restricted ?? false);
  const [entries, setEntries] = useState<Entry[] | null>(library ? null : []);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const storageGroup = useId();
  useEffect(() => {
    if (library && overview && entries === null) setEntries(accessEntries(overview, library.id));
  }, [library, overview, entries]);
  const saved = storages.filter((s) => !s.primary);
  const storageOf = (id: string) => (id ? storages.find((s) => String(s.id) === id) : primary);
  const moved = !!library && (path.replace(/\/+$/, "") !== library.relativePath.replace(/\/+$/, "") || storage !== was);
  const cleanPath = path.trim();
  const folder = cleanPath.replace(/\/+$/, "") || "library";
  const valid = !!cleanPath && (any || languages.length > 0);
  const save = async () => {
    setSaving(true);
    setError(null);
    const langs = any ? [] : languages;
    try {
      let id = library?.id;
      if (!library) {
        const made = await unwrap(api.POST("/api/v1/rootfolders", { body: { path: cleanPath, name: name.trim(), languages: langs, languageFolders, storageId: storage ? Number(storage) : undefined } }));
        id = made.id;
      } else if (!managed) {
        await unwrap(api.PUT("/api/v1/rootfolders/{id}/library", { params: { path: { id: library.id } }, body: { name: name.trim(), languages: langs, languageFolders } }));
        if (moved && !locked) {
          const storageId = storage !== was ? Number(storage || 0) : undefined;
          await unwrap(api.PUT("/api/v1/rootfolders/{id}", { params: { path: { id: library.id } }, body: { path: cleanPath, moveFiles, storageId } }));
          if (moveFiles) toast.success(t("Moving the library in the background"));
        }
      }
      if (id !== undefined && (library || restricted || (entries ?? []).length > 0)) {
        await unwrap(api.PUT("/api/v1/rootfolders/{id}/access", { params: { path: { id } }, body: { restricted, entries: entries ?? [] } }));
      }
      qc.invalidateQueries({ queryKey: ["rootfolders"] });
      qc.invalidateQueries({ queryKey: ["storages"] });
      qc.invalidateQueries({ queryKey: ["library-access"] });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!library) return;
    try {
      await unwrap(api.DELETE("/api/v1/rootfolders/{id}", { params: { path: { id: library.id } } }));
      qc.invalidateQueries({ queryKey: ["rootfolders"] });
      qc.invalidateQueries({ queryKey: ["library-access"] });
      onClose();
    } catch (e) {
      setError(e);
    }
  };
  const accessLibrary = library ? overview?.libraries.find((l) => l.id === library.id) : undefined;
  const fixed = managed || locked;
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={library ? t("Edit library") : t("Add library")}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span>
            {library && !managed && !locked && (
              <Button variant="danger" disabled={library.seriesCount > 0} title={library.seriesCount > 0 ? tr("Move or remove its titles first") : undefined} onClick={() => void remove()}>
                {t("Remove library")}
              </Button>
            )}
          </span>
          <span className="flex gap-2">
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button variant="primary" loading={saving} disabled={!valid || entries === null} onClick={() => void save()}>
              {t("Save")}
            </Button>
          </span>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        {managed && (
          <p className="text-sm text-muted">
            {t("Its name, folder and languages are set by {env}. Who sees it can be changed here.", { env: envOf(library!) })}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("Name")}>
            <Input aria-label={tr("Name")} value={name} disabled={managed} placeholder={folder.split("/").pop()} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t("Folder on the storage")}>
            <PrefixedInput prefix={storagePrefix(storageOf(storage))} value={path} disabled={fixed} onChange={setPath} placeholder={"manga"} />
          </Field>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-medium">{t("Storage")}</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {[{ id: "", label: primary ? storageName(primary) : defaultName, detail: tr("primary"), kind: primary?.kind ?? "local" }, ...saved.map((s) => ({ id: String(s.id), label: storageName(s), detail: s.kind === "local" ? tr("Disk") : "S3", kind: s.kind }))].map((o) => (
              <label key={o.id} className={clsx("flex cursor-pointer items-center gap-2.5 rounded-lg border p-3", storage === o.id ? "border-accent bg-accent/10" : "border-border", fixed && "cursor-default opacity-60")}>
                <input type="radio" name={storageGroup} className="size-4 accent-accent" disabled={fixed} checked={storage === o.id} onChange={() => setStorage(o.id)} />
                <HardDrive aria-hidden className="size-4 text-muted" />
                <span>
                  <span className="block font-semibold">{o.label}</span>
                  <span className="text-xs text-muted">{o.detail}</span>
                </span>
              </label>
            ))}
            {!fixed && (
              <button type="button" className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-dashed border-border p-3 text-sm text-accent-2" onClick={() => onAddStorage((id) => setStorage(String(id)))}>
                <Plus aria-hidden className="size-4" />
                {t("Add a storage…")}
              </button>
            )}
          </div>
          {moved && (
            <div className="flex flex-col gap-1">
              <Switch checked={moveFiles} onChange={setMoveFiles} label={t("Move the titles there (off: they were already moved)")} />
              <p className="text-xs text-muted">{t("Update library server path mappings if they point at the old location.")}</p>
            </div>
          )}
        </fieldset>

        <section className="flex flex-col gap-3 border-t border-border pt-5">
          <h3 className="font-semibold">{t("Languages")}</h3>
          <label className="flex cursor-pointer items-start gap-2.5">
            <input type="checkbox" className="mt-0.5 size-4 accent-accent" disabled={managed} checked={any} onChange={(e) => setAny(e.target.checked)} />
            <span>
              <span className="block font-medium">{t("Any language")}</span>
              <span className="text-sm text-muted">{t("Titles in every language can be added here.")}</span>
            </span>
          </label>
          {!any && (
            <div className="flex flex-col gap-2 pl-7">
              <span className="text-sm text-muted">{t("Only these languages")}</span>
              <div className="flex flex-wrap items-center gap-2">
                {languages.map((l) => (
                  <span key={l} className="inline-flex items-center gap-1 rounded-full border border-border bg-panel-2 py-1 pl-3 pr-1">
                    {languageName(l)}
                    <button type="button" aria-label={tr("Remove {language}", { language: languageName(l) })} disabled={managed} className="inline-flex size-7 items-center justify-center rounded-full text-muted hover:text-fg" onClick={() => setLanguages(languages.filter((x) => x !== l))}>
                      <X aria-hidden className="size-3.5" />
                    </button>
                  </span>
                ))}
                {!managed && (
                  <LanguageSelect
                    aria-label={t("Add language")}
                    className="w-48"
                    value=""
                    exclude={languages}
                    placeholder={tr("+ Add language")}
                    onChange={(l) => l && !languages.includes(l) && setLanguages([...languages, l])}
                  />
                )}
              </div>
              {languages.length === 0 && <p className="text-xs text-warn">{t("Pick at least one language, or take any language.")}</p>}
            </div>
          )}
          <label className="flex cursor-pointer items-start gap-2.5">
            <input type="checkbox" className="mt-0.5 size-4 accent-accent" disabled={managed} checked={languageFolders} onChange={(e) => setLanguageFolders(e.target.checked)} />
            <span>
              <span className="block font-medium">{t("Subfolder per language")}</span>
              <span className="text-sm text-muted">{t("Keeps titles in {a}, {b}.", { a: `${folder}/en/`, b: `${folder}/${(any ? "ja" : languages.find((l) => l !== "en")) || "ja"}/` })}</span>
            </span>
          </label>
        </section>

        <section className="flex flex-col gap-3 border-t border-border pt-5">
          <h3 className="flex items-center gap-2 font-semibold">
            <Users aria-hidden className="size-4 text-muted" />
            {t("Who sees it")}
          </h3>
          {entries === null ? <Loading /> : <AccessFields library={accessLibrary} restricted={restricted} onRestricted={setRestricted} entries={entries} onEntries={setEntries} />}
          <p className="text-xs text-muted">{t("A user listed here replaces what their group gets in this library. The same list shows on each group and user under Users.")}</p>
        </section>
        {error !== null && <ErrorBox error={error} />}
      </div>
    </Modal>
  );
}

/** PrefixedInput is a path field that shows where the path starts (a storage's folder or bucket). */
function PrefixedInput({ prefix, value, onChange, placeholder, disabled }: { prefix: string; value: string; onChange: (v: string) => void; placeholder?: string; disabled?: boolean }) {
  return (
    <span className={clsx("flex h-9 items-stretch overflow-hidden rounded-md border border-border bg-bg", disabled && "opacity-60")}>
      {prefix && <span className="flex items-center border-r border-border bg-panel-2 px-2 font-mono text-xs text-muted">{prefix}</span>}
      <input aria-label={tr("Path")} disabled={disabled} className="min-w-0 flex-1 bg-transparent px-2 font-mono text-sm text-fg outline-none" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </span>
  );
}
