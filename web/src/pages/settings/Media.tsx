import { t as tr, t } from "../../lib/i18n/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderInput, FolderPlus, Lock, Trash2, Users } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { useRootFolders } from "../../api/queries";
import { Badge, Button, Card, EnvLock, ErrorBox, Field, IconButton, Input, Loading, Modal, PageHeader, SaveBar, Select, Switch, Table, Td, Th } from "../../components/ui";
import { Storages, StorageDialog, storageName, storagePrefix, useStorageSettings, useStorages, type StorageRow } from "./Storages";
import { bytes, languageName } from "../../lib/format";
import { AUTO, LanguageSelect } from "../../components/LanguageSelect";
import { useToast } from "../../lib/toast";
import { useSettingsDoc } from "./useSettingsDoc";
import { LibraryAccessModal } from "../../components/LibraryAccess";

type Media = S["MediaManagement"];

export function MediaPage() {
  const { value: m, patch, save, saving, isLoading, error, lock, dirty, reset } = useSettingsDoc<Media>("media");
  const { data: preview } = useQuery({
    queryKey: ["naming-preview", m?.chapterFormat, m?.seriesFolderFormat],
    queryFn: () => unwrap(api.GET("/api/v1/settings/media/preview", { params: { query: { chapterFormat: m!.chapterFormat, folderFormat: m!.seriesFolderFormat } } })),
    enabled: !!m,
  });
  return (
    <>
      <PageHeader
        title={t("Media management")}
      />
      <RootFolders />
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {m && (
        <>
          <Card title={t("File naming")} className="mb-6">
            <div className="grid gap-4 md:grid-cols-2">
              <Field env={lock("chapterFormat")} label={t("Chapter file format")} help={t("Tokens: {Series Title} {Series CleanTitle} {Series Year} {Chapter:0000} {Volume:00} {Chapter Title} {Scanlator} {Source} {Language}. [ ] = optional group.")}>
                <Input value={m.chapterFormat} onChange={(e) => patch({ chapterFormat: e.target.value })} />
              </Field>
              <Field env={lock("seriesFolderFormat")} label={t("Series folder format")}>
                <Input value={m.seriesFolderFormat} onChange={(e) => patch({ seriesFolderFormat: e.target.value })} />
              </Field>
            </div>
            {preview && (
              <div className="mt-4 rounded-md bg-bg p-3 font-mono text-xs text-muted">
                <div>{preview.folder}/</div>
                <div className="ml-4">{preview.chapter}</div>
                <div className="ml-4">{preview.decimal}</div>
                <div className="ml-4">{preview.volume}</div>
              </div>
            )}
            <p className="mt-3 text-xs text-warn">{t("Keep scanlator, source and volume out of file names: upgrades replace files in place, and changing names later breaks read progress in Komga/Kavita.")}</p>
          </Card>
          <Card title={t("Library files")} className="mb-6">
            <div className="grid gap-4 md:grid-cols-2">
              <Switch env={lock("writeSeriesJson")} checked={m.writeSeriesJson} onChange={(v) => patch({ writeSeriesJson: v })} label={t("Write series.json (Komga series metadata)")} />
              <Switch env={lock("writeCover")} checked={m.writeCover} onChange={(v) => patch({ writeCover: v })} label={t("Write cover.jpg")} />
              <Switch env={lock("writeVolume")} checked={m.writeVolume} onChange={(v) => patch({ writeVolume: v })} label={t("Write volume numbers into ComicInfo.xml")} />
              <Switch
                env={lock("renameFolderOnTitleChange")}
                checked={m.renameFolderOnTitleChange}
                onChange={(v) => patch({ renameFolderOnTitleChange: v })}
                label={t("Rename a series folder when its title changes")}
              />
              <Field env={lock("minFreeSpaceMb")} label={t("Minimum free space (MB)")} help={t("Downloads pause when a root folder has less.")}>
                <Input type="number" value={m.minFreeSpaceMb} onChange={(e) => patch({ minFreeSpaceMb: Number(e.target.value) })} />
              </Field>
              <Field env={lock("fileMode")} label={t("File permissions")} help={t("Octal, e.g. 0664")}>
                <Input value={m.fileMode} onChange={(e) => patch({ fileMode: e.target.value })} />
              </Field>
              <Field env={lock("dirMode")} label={t("Folder permissions")}>
                <Input value={m.dirMode} onChange={(e) => patch({ dirMode: e.target.value })} />
              </Field>
            </div>
          </Card>
          <Card title={t("Recycle bin")}>
            <div className="grid gap-4 md:grid-cols-2">
              <Field env={lock("recycleBinPath")} label={t("Recycle bin folder")} help={t("Replaced and cleaned files go here. Empty = inside the data folder.")}>
                <Input value={m.recycleBinPath} onChange={(e) => patch({ recycleBinPath: e.target.value })} />
              </Field>
              <Field env={lock("recycleBinDays")} label={t("Keep recycled files (days)")} help={t("0 = forever")}>
                <Input type="number" value={m.recycleBinDays} onChange={(e) => patch({ recycleBinDays: Number(e.target.value) })} />
              </Field>
            </div>
          </Card>
        </>
      )}
      <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onDiscard={reset} />
    </>
  );
}

function RootFolders() {
  const { data, isLoading } = useRootFolders();
  const { data: storageList } = useStorages();
  const { data: storageSettings } = useStorageSettings();
  const locked = !!storageSettings?.locked;
  const qc = useQueryClient();
  const toast = useToast();
  const [path, setPath] = useState("");
  const [lang, setLang] = useState("");
  // "" is the primary storage, a number another storage
  const [storage, setStorage] = useState("");
  // the storage dialog: null closed, "new" adding one, a row editing it; then is
  // where a new storage goes once saved (the add row or the move dialog)
  const [editing, setEditing] = useState<{ storage: StorageRow | null; then?: (id: number) => void } | null>(null);
  const saved = (storageList ?? []).filter((s) => !s.primary);
  const primary = (storageList ?? []).find((s) => s.primary);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["rootfolders"] });
    qc.invalidateQueries({ queryKey: ["storages"] });
  };
  const add = async () => {
    try {
      await unwrap(api.POST("/api/v1/rootfolders", { body: { path, language: lang, storageId: storage ? Number(storage) : undefined } }));
      setPath("");
      setLang("");
      setStorage("");
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const [accessFor, setAccessFor] = useState<number | null>(null);
  const [relocating, setRelocating] = useState<{ id: number; path: string; moveFiles: boolean; storage: string; was: string } | null>(null);
  const storageOf = (id: string) => (id ? (storageList ?? []).find((s) => String(s.id) === id) : primary);
  const relocate = async () => {
    if (!relocating) return;
    const storageId = relocating.storage !== relocating.was ? Number(relocating.storage || 0) : undefined;
    try {
      await unwrap(api.PUT("/api/v1/rootfolders/{id}", { params: { path: { id: relocating.id } }, body: { path: relocating.path, moveFiles: relocating.moveFiles, storageId } }));
      toast.success(relocating.moveFiles ? "Moving the root folder in the background" : "Root folder location updated");
      setRelocating(null);
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const setLanguage = async (id: number, language: string) => {
    try {
      await unwrap(api.PUT("/api/v1/rootfolders/{id}/language", { params: { path: { id } }, body: { language } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const remove = async (id: number) => {
    try {
      await unwrap(api.DELETE("/api/v1/rootfolders/{id}", { params: { path: { id } } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const rows = [...(data ?? [])].sort((a, b) => a.id - b.id);
  const auto = rows.find((r) => r.language === AUTO);
  // folders the automatic one made are listed on its row, not as overrides
  const madeByAuto = (r: (typeof rows)[number]) => !!auto && r.id !== auto.id && parentOf(r.path) === auto.path.replace(/\/+$/, "");
  const made = rows.filter(madeByAuto);
  const overrides = rows.filter((r) => r !== auto && !madeByAuto(r));
  // each language has one folder: the oldest one holding it wins
  const holder = new Map<string, number>();
  for (const r of rows) {
    const l = r.language.toLowerCase();
    if (l && !holder.has(l)) holder.set(l, r.id);
  }
  const actions = (r: (typeof rows)[number], seriesCount: number) => (
    <Td className="text-right">
      {r.restricted && (
        <span title={tr("Only listed groups and users see it")} className="mr-1 inline-flex align-middle text-muted">
          <Lock className="size-4" aria-label={tr("Only listed groups and users see it")} />
        </span>
      )}
      <IconButton title={t("Who sees it")} onClick={() => setAccessFor(r.id)}>
        <Users className="size-4" />
      </IconButton>
      {!locked && (
        <IconButton title={t("Change location")} disabled={!!r.managedBy} onClick={() => setRelocating({ id: r.id, path: r.relativePath, moveFiles: true, storage: String(r.storageId ?? ""), was: String(r.storageId ?? "") })}>
          <FolderInput className="size-4" />
        </IconButton>
      )}
      <IconButton title={r.managedBy ? tr("Set by MANGARR_ROOT_FOLDERS or storage.json") : tr("Remove")} onClick={() => remove(r.id)} disabled={seriesCount > 0 || !!r.managedBy}>
        <Trash2 className="size-4" />
      </IconButton>
    </Td>
  );
  const space = (r: (typeof rows)[number]) => (
    <Td className="whitespace-nowrap">
      {!r.accessible ? (
        <Badge tone="err">{r.error}</Badge>
      ) : r.objectStorage ? (
        <span title={tr("A bucket has no free space to measure: this is what its files take.")}>{t("{size} used", { size: bytes(r.usedBytes) })}</span>
      ) : r.freeSpace > 0 ? (
        t("{size} free", { size: bytes(r.freeSpace) })
      ) : (
        "—"
      )}
    </Td>
  );
  const defaultName = primary ? storageName(primary) : tr("This server's disk");
  const storageCell = (r: (typeof rows)[number]) => {
    const s = (storageList ?? []).find((x) => x.id === r.storageId);
    return <Td>{s ? <Badge tone={s.kind === "s3" ? "info" : undefined}>{storageName(s)}</Badge> : <Badge>{defaultName}</Badge>}</Td>;
  };
  /** storagePicker picks a storage; its last entry opens the dialog to add one. */
  const storagePicker = (value: string, onChange: (v: string) => void, className?: string) => (
    <Select
      aria-label={tr("Storage")}
      className={className}
      value={value}
      onChange={(e) => {
        if (e.target.value === "new") setEditing({ storage: null, then: (id) => onChange(String(id)) });
        else onChange(e.target.value);
      }}
    >
      <option value="">{tr("{name} (primary)", { name: defaultName })}</option>
      {saved.map((s) => (
        <option key={s.id} value={String(s.id)}>
          {storageName(s)}
        </option>
      ))}
      <option value="new">{tr("Add a storage…")}</option>
    </Select>
  );
  return (
    <>
    <Storages onEdit={(s) => setEditing({ storage: s })} />
    <Card title={t("Root folders")} className="mb-6">
      {accessFor !== null && <LibraryAccessModal folderId={accessFor} onClose={() => setAccessFor(null)} />}
      {relocating && (
        <Modal
          open
          onClose={() => setRelocating(null)}
          title={t("Change root folder location")}
          footer={
            <>
              <Button onClick={() => setRelocating(null)}>{t("Cancel")}</Button>
              <Button variant="primary" onClick={relocate}>
                {relocating.moveFiles ? tr("Move series") : tr("Update path")}
              </Button>
            </>
          }
        >
          <Field label={t("Path inside the storage")}>
            <PrefixedInput prefix={storagePrefix(storageOf(relocating.storage))} value={relocating.path} onChange={(v) => setRelocating({ ...relocating, path: v })} />
          </Field>
          <Field className="mt-3" label={t("Storage")} help={relocating.storage !== relocating.was ? t("The series are copied to the new storage, then removed from the old one.") : undefined}>
            {storagePicker(relocating.storage, (v) => setRelocating((cur) => (cur ? { ...cur, storage: v } : cur)))}
          </Field>
          <div className="mt-3">
            <Switch
              checked={relocating.moveFiles}
              onChange={(v) => setRelocating({ ...relocating, moveFiles: v })}
              label={t("Move the series folders there (off: they were already moved)")}
            />
          </div>
          <p className="mt-2 text-xs text-muted">{t("Update library server path mappings if they point at the old location.")}</p>
        </Modal>
      )}
      {isLoading && <Loading />}
      {rows.length > 0 && (
        <Table className="mb-4">
          <thead>
            <tr>
              <Th>{t("Storage")}</Th>
              <Th>{t("Path")}</Th>
              <Th>{t("Language")}</Th>
              <Th>{t("Series")}</Th>
              <Th>{t("Space")}</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {auto && (
              <tr className="bg-accent/5">
                {storageCell(auto)}
                <Td>
                  <span className="flex flex-col gap-1">
                    <span className="font-mono text-xs">
                      {auto.relativePath.replace(/\/+$/, "")}/<span className="text-accent-2">{"{language}"}</span> {auto.managedBy && <EnvLock env={auto.managedBy === "file" ? "storage.json" : "MANGARR_ROOT_FOLDERS"} />}
                    </span>
                    {made.length > 0 && <span className="text-xs text-muted">{t("Made so far: {list}", { list: made.map((r) => languageName(r.language)).join(" · ") })}</span>}
                  </span>
                </Td>
                <Td>
                  <span className="flex flex-wrap items-center gap-2">
                    {t("Every other language")}
                    <Badge tone="accent">{t("automatic")}</Badge>
                  </span>
                </Td>
                <Td>{made.reduce((n, r) => n + r.seriesCount, auto.seriesCount)}</Td>
                {space(auto)}
                {actions(auto, auto.seriesCount + made.length)}
              </tr>
            )}
            {overrides.map((r) => (
              <tr key={r.id}>
                {storageCell(r)}
                <Td className="font-mono text-xs">
                  {r.relativePath} {r.managedBy && <EnvLock env={r.managedBy === "file" ? "storage.json" : "MANGARR_ROOT_FOLDERS"} />}
                </Td>
                <Td>
                  {r.language ? (
                    <span className="flex flex-wrap items-center gap-2">
                      {languageName(r.language)}
                      {holder.get(r.language.toLowerCase()) !== r.id && <Badge tone="warn" title={tr("Another folder already holds this language; new titles go there.")}>{t("unused")}</Badge>}
                    </span>
                  ) : (
                    <LanguagePicker onSet={(l) => void setLanguage(r.id, l)} />
                  )}
                </Td>
                <Td>{r.seriesCount}</Td>
                {space(r)}
                {actions(r, r.seriesCount)}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {!locked && (
        <div className="flex flex-wrap gap-2">
          {storagePicker(storage, setStorage, "w-56")}
          <PrefixedInput className="max-w-md flex-1" prefix={storagePrefix(storageOf(storage))} value={path} onChange={setPath} placeholder={"manga/en"} />
          <LanguageSelect aria-label={t("Language")} className="w-56" value={lang} onChange={setLang} auto={!auto} placeholder={tr("Language…")} />
          <Button icon={<FolderPlus className="size-4" />} disabled={!path || !lang} onClick={add}>{t("Add root folder")}</Button>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">
        {auto
          ? t("The automatic folder gets a subfolder for each language the first time you add a title in it. A folder set for one language takes that language instead.")
          : t("Add an automatic folder to get a subfolder for each language, or add a folder for each language yourself. A title in a language without a folder can't be added.")}
      </p>
      <p className="mt-2 text-xs text-muted">
        {t("A root folder's path is inside its storage: a folder under the storage's folder on disk, or a key prefix in a bucket. To put a folder on other storage, change its location: its series are copied over, then removed from the old storage.")}
      </p>
    </Card>
    {editing && (
      <StorageDialog
        storage={editing.storage}
        onClose={() => setEditing(null)}
        onSaved={(s) => {
          editing.then?.(s.id);
          setEditing(null);
        }}
      />
    )}
    </>
  );
}

/** PrefixedInput is a path field that shows where the path starts (a storage's folder or bucket). */
function PrefixedInput({ prefix, value, onChange, placeholder, className }: { prefix: string; value: string; onChange: (v: string) => void; placeholder?: string; className?: string }) {
  return (
    <span className={`flex h-9 items-stretch overflow-hidden rounded-md border border-border bg-bg ${className ?? ""}`}>
      {prefix && <span className="flex items-center border-r border-border bg-panel-2 px-2 font-mono text-xs text-muted">{prefix}</span>}
      <input aria-label={tr("Path")} className="min-w-0 flex-1 bg-transparent px-2 font-mono text-sm text-fg outline-none" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </span>
  );
}

function parentOf(path: string): string {
  return path.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
}

/** LanguagePicker sets the language of a folder that has none. */
function LanguagePicker({ onSet }: { onSet: (lang: string) => void }) {
  const [v, setV] = useState("");
  return (
    <span className="flex items-center gap-1">
      <LanguageSelect aria-label={t("Language")} className="w-40" value={v} onChange={setV} placeholder={tr("Choose…")} />
      <Button size="sm" disabled={!v} onClick={() => onSet(v)}>{t("Set")}</Button>
    </span>
  );
}
