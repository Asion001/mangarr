import { t as tr, t } from "../../lib/i18n/core";
import { useState } from "react";
import { Download, Eraser, FileText, FolderInput, List, MoreHorizontal, PenLine, Radio, RefreshCw, SlidersHorizontal, Star, Tag, Trash2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { useProfiles, useRootFolders, useTags } from "../../api/queries";
import type { RowAction } from "../../components/list/actions";
import { Button, Chip, Confirm, ErrorBox, Field, Input, Loading, Modal, Segmented, Select, Switch } from "../../components/ui";
import { useToast } from "../../lib/toast";
import { useAccount } from "../../lib/account";
import { BulkSourcesModal } from "./BulkSources";
import { readingListName, readingStatusName, readingStatuses, useReadingLists } from "../../lib/readingLists";

/** RenameModal previews and applies renames to the current naming format. */
export function RenameModal({
  seriesIds,
  onClose,
}: {
  seriesIds: number[];
  onClose: () => void;
}) {
  const toast = useToast();
  const [folders, setFolders] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ["rename-preview", seriesIds, folders],
    queryFn: () =>
      unwrap(
        api.POST("/api/v1/series/rename/preview", {
          body: { seriesIds, folders },
        }),
      ),
  });
  const [applying, setApplying] = useState(false);
  const files = (data ?? []).reduce((n, s) => n + s.files.length, 0);
  const dirs = (data ?? []).filter((s) => s.folderTo).length;
  const apply = async () => {
    setApplying(true);
    try {
      await unwrap(
        api.POST("/api/v1/series/rename", { body: { seriesIds, folders } }),
      );
      toast.success(
        tr("Renaming in the background"),
        tr("Reader progress is restored on library servers afterwards."),
      );
      onClose();
    } catch (e) {
      toast.fromError(e);
    } finally {
      setApplying(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t("Rename files")}
      size="xl"
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button
            variant="primary"
            loading={applying}
            disabled={!files && !dirs}
            onClick={apply}
          >{t("Rename") + " "}{files}{" " + t("files")}{dirs ? ` ${t("and {count} folders", { count: dirs })}` : ""}
          </Button>
        </>
      }
    >
      <Switch
        checked={folders}
        onChange={setFolders}
        label={t("Also rename series folders to the folder format")}
      />
      <p className="mb-3 mt-2 text-xs text-muted">{t("Names follow Settings → Media management. Library servers may treat renamed files as new books; mangarr restores readers' progress afterwards.")}</p>
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && data.length === 0 && (
        <p className="text-sm text-muted">{t("Everything already matches the naming format.")}</p>
      )}
      <div className="flex max-h-[55vh] flex-col gap-3 overflow-y-auto">
        {data?.map((s) => (
          <div key={s.seriesId}>
            <div className="text-sm font-medium">{s.title}</div>
            {s.folderTo && (
              <div className="font-mono text-xs">
                <span className="text-muted">{s.folderFrom}/</span> →{" "}
                <span className="text-accent-2">{s.folderTo}/</span>
              </div>
            )}
            {s.files.map((f) => (
              <div key={f.chapterId} className="font-mono text-xs break-all">
                <span className="text-muted">{f.from}</span> →{" "}
                <span className="text-accent-2">{f.to}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}

type Editor = {
  monitored?: boolean;
  monitorNew?: "all" | "none";
  profileId?: number;
  rootFolderId?: number;
  moveFiles?: boolean;
  tags?: number[];
  tagMode?: "add" | "remove" | "replace";
};

/** ListChange is a bulk change to the caller's own status and lists. */
type ListChange = { action: "status"; status: string } | { action: "add" | "remove"; listId: number };

type Change = { text: string; body: Editor | ListChange };

type Open = {
  dialog: "confirm" | "list" | "profile" | "tags" | "sources" | "move" | "rename" | "files" | "delete";
  /** ids are the series it was opened for, also if the selection changes meanwhile */
  ids: number[];
  change?: Change;
  /** gone hears which series were deleted, to take them out of the selection */
  gone?: (ids: number[]) => void;
};

/**
 * useMassEdit is what can be done with selected series, or with one: actions
 * for the bar over a selection, and the dialogs they open. What a menu
 * changes is asked about first.
 */
export function useMassEdit() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: profiles } = useProfiles();
  const { data: roots } = useRootFolders();
  const { data: tags } = useTags();
  const { data: mine } = useReadingLists();
  const deletes = useAccount().can("library.delete");
  const [open, setOpen] = useState<Open>();
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listName, setListName] = useState("");
  const [rootId, setRootId] = useState(0);
  const [moveFiles, setMoveFiles] = useState(true);
  const [profileId, setProfileId] = useState(0);
  const [tagMode, setTagMode] = useState<"add" | "remove">("add");
  const [picked, setPicked] = useState<number[]>([]);
  const ids = open?.ids ?? [];
  const count = ids.length;
  const close = () => setOpen(undefined);
  const edit = async (body: Editor, done?: string) => {
    setBusy(true);
    try {
      const r = await unwrap(api.POST("/api/v1/series/editor", { body: { seriesIds: ids, ...body } }));
      qc.invalidateQueries({ queryKey: ["series"] });
      toast.success(done ?? t("{count} series updated", { count: r.updated }), r.moves ? t("{count} moving in the background", { count: r.moves }) : undefined);
      close();
    } catch (e) {
      toast.fromError(e);
    } finally {
      setBusy(false);
    }
  };
  const changeLists = async (change: ListChange) => {
    setBusy(true);
    try {
      const r = await unwrap(api.POST("/api/v1/series/lists/bulk", { body: { seriesIds: ids, ...change } as never }));
      qc.invalidateQueries({ queryKey: ["me", "lists"] });
      qc.invalidateQueries({ queryKey: ["series"] });
      toast.success(t("Lists updated for {count} titles", { count: r.updated }));
      close();
    } catch (e) {
      toast.fromError(e);
    } finally {
      setBusy(false);
    }
  };
  const newList = async () => {
    const name = listName.trim();
    if (!name) return;
    try {
      const made = await unwrap(api.POST("/api/v1/me/lists", { body: { name } }));
      setListName("");
      await changeLists({ action: "add", listId: made.id });
    } catch (e) {
      toast.fromError(e);
    }
  };
  const command = async (name: "SearchMissing" | "RefreshSeries" | "RefreshMetadata", seriesIds: number[], label: string) => {
    try {
      await unwrap(api.POST("/api/v1/commands", { body: { name, body: { seriesIds } } }));
      toast.info(label);
    } catch (e) {
      toast.fromError(e);
    }
  };
  const removeAll = async () => {
    setBusy(true);
    const done: number[] = [];
    try {
      for (const id of ids) {
        await unwrap(api.DELETE("/api/v1/series/{id}", { params: { path: { id }, query: { deleteFiles } } }));
        done.push(id);
      }
      toast.success(t("{count} series deleted", { count: done.length }));
      close();
    } catch (e) {
      toast.fromError(e, t("Stopped after {count} series", { count: done.length }));
      // a retry starts with the series that are left
      setOpen((o) => o && { ...o, ids: ids.filter((id) => !done.includes(id)) });
    } finally {
      open?.gone?.(done);
      qc.invalidateQueries({ queryKey: ["series"] });
      setBusy(false);
    }
  };
  // removeFiles deletes the downloaded chapter files but keeps the series
  const removeFiles = async () => {
    setBusy(true);
    try {
      const r = await unwrap(api.POST("/api/v1/series/files/delete", { body: { seriesIds: ids } }));
      toast.success(t("Deleted chapter files: {count}", { count: r.removed }), r.skipped ? t("{count} skipped", { count: r.skipped }) : undefined);
      close();
    } catch (e) {
      toast.fromError(e);
    } finally {
      qc.invalidateQueries({ queryKey: ["series"] });
      setBusy(false);
    }
  };
  const lists = mine?.lists ?? [];

  /** actions are for a selection: the common ones first, the rest under More. */
  const actions = (on: number[], gone?: Open["gone"]): RowAction[] => {
    const n = { count: on.length };
    const ask = (label: string, text: string, body: Editor | ListChange): RowAction => ({ label, run: () => setOpen({ dialog: "confirm", ids: on, change: { text, body } }) });
    return [
      {
        label: t("Monitor"), icon: <Star />, items: [
          ask(t("Monitor"), t("Monitor {count} series?", n), { monitored: true }),
          ask(t("Unmonitor"), t("Stop monitoring {count} series?", n), { monitored: false }),
          { label: t("New chapters"), heading: true },
          ask(t("Download new chapters"), t("Download new chapters of {count} series?", n), { monitorNew: "all" }),
          ask(t("Don’t monitor new chapters"), t("Stop monitoring new chapters of {count} series?", n), { monitorNew: "none" }),
        ],
      },
      { label: t("Download"), icon: <Download />, run: () => void command("SearchMissing", on, t("Searching missing chapters of {count} series", n)) },
      { label: t("Refresh"), icon: <RefreshCw />, run: () => void command("RefreshSeries", on, t("Refreshing {count} series", n)) },
      {
        label: t("Add to list"), icon: <List />, items: [
          { label: t("Status (one at a time)"), heading: true },
          ...readingStatuses.map((st) => ask(readingStatusName(st), t("Mark {count} series as {status}?", { ...n, status: readingStatusName(st) }), { action: "status", status: st })),
          ask(t("Clear status"), t("Clear the status of {count} series?", n), { action: "status", status: "" }),
          { label: t("My lists"), heading: true },
          ...lists.map((l) => ask(readingListName(l), t("Add {count} series to {list}?", { ...n, list: readingListName(l) }), { action: "add", listId: l.id })),
          { label: t("New list…"), run: () => setOpen({ dialog: "list", ids: on }) },
          ...(lists.length > 0 ? [{ label: t("Take out of"), heading: true }] : []),
          ...lists.map((l) => ask(readingListName(l), t("Take {count} series out of {list}?", { ...n, list: readingListName(l) }), { action: "remove", listId: l.id })),
        ],
      },
      { label: t("More"), icon: <MoreHorizontal />, items: more(on, gone) },
    ];
  };
  const more = (on: number[], gone?: Open["gone"]): RowAction[] => [
    { label: t("Refresh metadata"), icon: <FileText />, run: () => void command("RefreshMetadata", on, t("Refreshing metadata of {count} series", { count: on.length })) },
    { label: t("Profile…"), icon: <SlidersHorizontal />, run: () => { setProfileId(0); setOpen({ dialog: "profile", ids: on }); } },
    { label: t("Tags…"), icon: <Tag />, run: () => { setPicked([]); setTagMode("add"); setOpen({ dialog: "tags", ids: on }); } },
    { label: t("Sources…"), icon: <Radio />, run: () => setOpen({ dialog: "sources", ids: on }) },
    { label: t("Move…"), icon: <FolderInput />, run: () => setOpen({ dialog: "move", ids: on }) },
    { label: t("Rename files…"), icon: <PenLine />, run: () => setOpen({ dialog: "rename", ids: on }) },
    ...(deletes ? [
      { label: t("Delete files…"), icon: <Eraser />, danger: true, run: () => setOpen({ dialog: "files", ids: on }) },
      { label: t("Delete series…"), icon: <Trash2 />, danger: true, run: () => { setDeleteFiles(false); setOpen({ dialog: "delete", ids: on, gone }); } },
    ] : []),
  ];
  /** rowActions are for one title. */
  const rowActions = (id: number): RowAction[] => {
    const [, download, refresh] = actions([id]);
    return [{ ...download, label: t("Search missing chapters") }, { ...refresh, label: t("Refresh sources") }, ...more([id])];
  };

  const is = (dialog: Open["dialog"]) => open?.dialog === dialog;
  const change = open?.change;
  const dialogs = (
    <>
      {change && (
        <Confirm open title={change.text} message={null} confirmLabel={t("Apply")} loading={busy} onClose={close} onConfirm={() => void ("action" in change.body ? changeLists(change.body) : edit(change.body))} />
      )}
      {is("profile") && (
        <Modal
          open
          onClose={close}
          title={t("Profile of {count} series", { count })}
          size="sm"
          footer={
            <>
              <Button disabled={busy} onClick={close}>{t("Cancel")}</Button>
              <Button variant="primary" loading={busy} disabled={!profileId} onClick={() => void edit({ profileId })}>{t("Apply")}</Button>
            </>
          }
        >
          <Field label={t("Profile")}>
            <Select value={profileId} onChange={(e) => setProfileId(Number(e.target.value))}>
              <option value={0}>{t("Choose…")}</option>
              {profiles?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        </Modal>
      )}
      {is("tags") && (
        <Modal
          open
          onClose={close}
          title={t("Tags of {count} series", { count })}
          size="sm"
          footer={
            <>
              <Button disabled={busy} onClick={close}>{t("Cancel")}</Button>
              <Button variant="primary" loading={busy} disabled={!picked.length} onClick={() => void edit({ tags: picked, tagMode })}>{t("Apply")}</Button>
            </>
          }
        >
          {tags?.length ? (
            <div className="flex flex-col items-start gap-4">
              <Segmented label={t("Tags")} value={tagMode} onChange={setTagMode} options={[{ value: "add", label: t("Add") }, { value: "remove", label: t("Remove") }]} />
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => <Chip key={tag.id} on={picked.includes(tag.id)} onClick={() => setPicked((old) => (old.includes(tag.id) ? old.filter((x) => x !== tag.id) : [...old, tag.id]))}>{tag.label}</Chip>)}
              </div>
            </div>
          ) : <p className="text-sm text-muted">{t("No tags yet — add them in Edit")}</p>}
        </Modal>
      )}
      {is("list") && (
        <Modal
          open
          onClose={close}
          title={t("New list for {count} series", { count })}
          footer={
            <>
              <Button disabled={busy} onClick={close}>{t("Cancel")}</Button>
              <Button variant="primary" type="submit" form="bulk-new-list" loading={busy} disabled={!listName.trim()}>{t("Add")}</Button>
            </>
          }
        >
          <form id="bulk-new-list" onSubmit={(e) => { e.preventDefault(); void newList(); }}>
            <Field label={t("List name")}>
              <Input autoFocus aria-label={t("List name")} value={listName} maxLength={100} onChange={(e) => setListName(e.target.value)} />
            </Field>
          </form>
        </Modal>
      )}
      {is("sources") && <BulkSourcesModal ids={ids} onClose={close} />}
      {is("delete") && (
        <Modal
          open
          onClose={close}
          title={t("Delete {count} series", { count })}
          footer={
            <>
              <Button disabled={busy} onClick={close}>{t("Cancel")}</Button>
              <Button variant="danger" loading={busy} onClick={() => void removeAll()}>{t("Delete")}</Button>
            </>
          }
        >
          <p className="mb-3 text-sm">{t("They leave the library and stop downloading. Read progress in Komga/Kavita is not touched.")}</p>
          <Switch checked={deleteFiles} onChange={setDeleteFiles} label={t("Also delete their files from disk")} />
        </Modal>
      )}
      {is("files") && (
        <Modal
          open
          onClose={close}
          title={t("Delete files of {count} series", { count })}
          footer={
            <>
              <Button disabled={busy} onClick={close}>{t("Cancel")}</Button>
              <Button variant="danger" loading={busy} onClick={() => void removeFiles()}>{t("Delete files")}</Button>
            </>
          }
        >
          <p className="mb-2 text-sm">{t("Every downloaded chapter file of these series is deleted (into the recycle bin when it is on).")}</p>
          <p className="text-sm text-muted">{t("The series stay in the library. Their chapters are kept in the list and will not download again until restored.")}</p>
        </Modal>
      )}
      {is("move") && (
        <Modal
          open
          onClose={close}
          title={t("Move {count} series", { count: ids.length })}
          footer={
            <>
              <Button onClick={close}>{t("Cancel")}</Button>
              <Button
                variant="primary"
                disabled={!rootId}
                onClick={async () => {
                  await edit(
                    { rootFolderId: rootId, moveFiles },
                    t("Moving in the background"),
                  );
                }}
              >{t("Move")}</Button>
            </>
          }
        >
          <Field label={t("Library")}>
            <Select
              value={rootId}
              onChange={(e) => setRootId(Number(e.target.value))}
            >
              <option value={0}>{t("Choose…")}</option>
              {roots?.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.path}
                </option>
              ))}
            </Select>
          </Field>
          <div className="mt-3">
            <Switch
              checked={moveFiles}
              onChange={setMoveFiles}
              label={t("Move the files (off: they were already moved by hand)")}
            />
          </div>
          <p className="mt-3 text-xs text-muted">{t("Moving to a folder another Komga/Kavita library reads resets read progress there; mangarr writes readers' progress back once the server has scanned the new location (readers need linked accounts).")}</p>
        </Modal>
      )}
      {is("rename") && <RenameModal seriesIds={ids} onClose={close} />}
    </>
  );
  return { actions, rowActions, dialogs };
}
