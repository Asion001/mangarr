import clsx from "clsx";
import { useEffect, useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Pause, Play } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { useProfiles, useRootFolders, useUsers } from "../../api/queries";
import { LibraryButton, LibraryCards } from "../../components/LibraryPicker";
import { Button, Card, Field, Progress, Radio, Select, Switch } from "../../components/ui";
import { bytes } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import { useToast } from "../../lib/toast";
import { ConnectionFields } from "./MangarrServer";

type Import = S["ImportResource"];
type Options = S["ImportOptions"];

/** CopyCard shows how far the chapter files of an import are copied. */
export function CopyCard({ imp, copy, onChanged }: { imp: Import; copy: S["CopyProgress"]; onChanged: () => void }) {
  const toast = useToast();
  const pause = useMutation({
    mutationFn: (paused: boolean) => unwrap(api.PUT("/api/v1/imports/{id}/copy", { params: { path: { id: imp.id } }, body: { paused } })),
    onSuccess: onChanged,
    onError: (e) => toast.fromError(e, t("Update failed")),
  });
  const all = copy.done + copy.waiting;
  return (
    <Card
      className="mb-4"
      title={copy.waiting === 0 ? t("Chapters are copied") : copy.paused ? t("Copying is paused") : t("Copying chapters")}
      actions={copy.waiting > 0 && (
        <Button size="sm" loading={pause.isPending} icon={copy.paused ? <Play className="size-4" /> : <Pause className="size-4" />} onClick={() => pause.mutate(!copy.paused)}>
          {copy.paused ? t("Continue copying") : t("Pause copying")}
        </Button>
      )}
    >
      <div className="space-y-2 text-sm">
        <div className="flex flex-wrap justify-between gap-x-4">
          <span className="font-medium">{t("Chapters copied")}</span>
          <span className="tabular-nums text-muted">
            {t("{done} of {count}", { done: copy.done.toLocaleString(), count: all.toLocaleString() })}, {t("{done} of {count}", { done: bytes(copy.doneBytes), count: bytes(copy.allBytes) })}
          </span>
        </div>
        <Progress value={copy.allBytes ? (100 * copy.doneBytes) / copy.allBytes : 100} tone={copy.waiting === 0 ? "ok" : copy.paused ? "warn" : "accent"} />
        {copy.waiting > 0 && <p className="text-xs text-muted">{t("You can leave this page. After a restart it goes on where it stopped.")}</p>}
        {copy.failed > 0 && <p className="text-xs text-muted">{t("{count} couldn't be copied and are downloaded from the sources instead.", { count: copy.failed.toLocaleString() })}</p>}
      </div>
      {copy.waiting > 0 && !!imp.error && <Reconnect imp={imp} onChanged={onChanged} />}
    </Card>
  );
}

/** Reconnect asks for the other server's address and key again. */
function Reconnect({ imp, onChanged }: { imp: Import; onChanged: () => void }) {
  const toast = useToast();
  const [url, setUrl] = useState(imp.remoteUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const connect = useMutation({
    mutationFn: () => unwrap(api.PUT("/api/v1/imports/{id}/connection", { params: { path: { id: imp.id } }, body: { url: url.trim(), apiKey: apiKey.trim() } })),
    onSuccess: () => {
      setApiKey("");
      onChanged();
    },
    onError: (e) => toast.fromError(e, t("Couldn't connect")),
  });
  return (
    <form
      className="mt-4 flex flex-col gap-3 border-t border-border pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (url.trim() && apiKey.trim()) connect.mutate();
      }}
    >
      <ConnectionFields url={url} setUrl={setUrl} apiKey={apiKey} setApiKey={setApiKey} />
      <Button type="submit" className="self-start" loading={connect.isPending} disabled={!url.trim() || !apiKey.trim()}>{t("Connect")}</Button>
    </form>
  );
}

/** MangarrOptions decide where another server's libraries and readers go, and what happens to the chapters. */
export function MangarrOptions({ imp, disabled, onSaved }: { imp: Import; disabled: boolean; onSaved: () => void }) {
  const toast = useToast();
  const group = useId();
  const { data: roots } = useRootFolders();
  const { data: profiles } = useProfiles();
  const { data: users } = useUsers();
  // the same list ImportEntries shows: it says how big each library is
  const entries = useQuery({
    queryKey: ["import-entries", imp.id],
    queryFn: async () => (await unwrap(api.GET("/api/v1/imports/{id}/entries", { params: { path: { id: imp.id }, query: { pageSize: 20000 } } }))).items ?? [],
  });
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
  const rule = (c: string) => o.categories?.[c] ?? {};
  const setRule = (c: string, patch: Partial<S["ImportCategory"]>) => save({ ...o, categories: { ...(o.categories ?? {}), [c]: { ...rule(c), ...patch } } });
  const sizes = new Map<string, { titles: number; bytes: number }>();
  for (const e of entries.data ?? []) {
    const name = e.data.mangarr?.library ?? "";
    const sum = sizes.get(name) ?? { titles: 0, bytes: 0 };
    sizes.set(name, { titles: sum.titles + 1, bytes: sum.bytes + (e.filesSize ?? 0) });
  }
  const libraries = imp.info.categories ?? [];
  const readers = imp.info.readers ?? [];
  // what the titles that will be imported need, and the space of the library they go to
  const chosen = (entries.data ?? []).filter((e) => e.selected && e.state !== "imported");
  const need = chosen.reduce((n, e) => n + (e.filesSize ?? 0), 0);
  const targets = new Set(chosen.map((e) => rule(e.data.mangarr?.library ?? "").rootFolderId || o.rootFolderId));
  const free = (roots ?? []).filter((r) => targets.has(r.id) && r.freeSpace > 0).map((r) => r.freeSpace);
  const least = free.length ? Math.min(...free) : 0;
  const tight = o.chapters === "copy" && least > 0 && need > least;
  const chapters = [
    { value: "copy", label: t("Copy the files"), detail: least > 0 ? t("{size}, {free} is free here", { size: bytes(need), free: bytes(least) }) : bytes(need) },
    { value: "download", label: t("Download again"), detail: t("From each title's sources") },
    { value: "none", label: t("Titles only"), detail: t("Add them without chapters") },
  ] as const;
  const above = { label: t("Library above"), detail: roots?.find((r) => r.id === o.rootFolderId)?.name ?? t("not chosen") };

  return (
    <Card title={t("Import options")}>
      <div className="mb-5">
        <div className="mb-2 text-sm font-medium">{t("Library")}</div>
        <LibraryCards value={o.rootFolderId} disabled={disabled} onChange={(id) => save({ ...o, rootFolderId: id })} />
      </div>
      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <div>
          <div className="mb-2 text-sm font-medium">{t("Libraries there")}</div>
          <div className="grid gap-3">
            {libraries.map((c) => (
              <div key={c} className={clsx("flex flex-wrap items-center gap-2 text-sm", rule(c).skip && "text-muted")}>
                <Switch checked={!rule(c).skip} disabled={disabled} onChange={(v) => setRule(c, { skip: !v })} label={<span className="sr-only">{t("Import {title}", { title: c })}</span>} />
                <span className="min-w-0 flex-1 basis-32">
                  <span className="block truncate font-medium">{c}</span>
                  <span className="block text-xs text-muted">{t("{count} titles", { count: sizes.get(c)?.titles ?? 0 })}, {bytes(sizes.get(c)?.bytes ?? 0)}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                <LibraryButton disabled={disabled || rule(c).skip} value={rule(c).rootFolderId ?? 0} inherit={above} onChange={(id) => setRule(c, { rootFolderId: id })} />
                <Select className="w-auto max-w-full" aria-label={t("Profile for {name}", { name: c })} disabled={disabled || rule(c).skip} value={rule(c).profileId ?? 0} onChange={(e) => setRule(c, { profileId: Number(e.target.value) })}>
                  <option value={0}>{t("Default profile")}</option>
                  {profiles?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
                </span>
              </div>
            ))}
          </div>
        </div>
        {readers.length > 0 && (
          <div>
            <div className="mb-2 text-sm font-medium">{t("Reading progress")} <span className="font-normal text-muted">{t("progress further along here is kept")}</span></div>
            <div className="grid gap-3">
              {readers.map((name) => (
                <div key={name} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 basis-32">
                    <span className="block truncate font-medium">{name}</span>
                    <span className="block text-xs text-muted">{t("chapters read: {count}", { count: (imp.info.readChapters?.[name] ?? 0).toLocaleString() })}</span>
                  </span>
                  <Select className="w-44 max-w-full" aria-label={t("Who gets the progress of {name}", { name })} disabled={disabled} value={o.readers?.[name] ?? 0} onChange={(e) => save({ ...o, readers: { ...(o.readers ?? {}), [name]: Number(e.target.value) } })}>
                    <option value={0}>{t("Nobody")}</option>
                    {users?.map((u) => <option key={u.id} value={u.id}>{u.displayName || u.username}</option>)}
                  </Select>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <fieldset disabled={disabled} className="mt-5">
        <legend className="mb-2 text-sm font-medium">{t("Chapters")}</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {chapters.map((c) => (
            <label key={c.value} className={clsx("flex items-start gap-2.5 rounded-lg border p-2.5", disabled ? "opacity-55" : "cursor-pointer", o.chapters === c.value ? "border-accent bg-accent/10" : "border-border")}>
              <Radio name={group} className="mt-0.5" checked={o.chapters === c.value} onChange={() => save({ ...o, chapters: c.value })} />
              <span className="min-w-0 flex-1 text-sm">
                <span className="block font-semibold">{c.label}</span>
                <span className="block text-xs text-muted">{c.detail}</span>
              </span>
            </label>
          ))}
        </div>
        {tight && <p className="mt-2 text-xs text-warn">{t("There may be too little free space for all of the files. Copying stops when the disk is full.")}</p>}
      </fieldset>
      {o.chapters === "copy" && !imp.connected && <Reconnect imp={imp} onChanged={onSaved} />}

      <fieldset disabled={disabled} className="mt-5 grid items-start gap-4 md:grid-cols-3">
        <Field label={t("Monitor")}>
          <Select value={o.monitor} disabled={o.chapters === "none"} onChange={(e) => save({ ...o, monitor: e.target.value as Options["monitor"] })}>
            <option value="keep">{t("Keep what is monitored there")}</option>
            <option value="unread">{t("From the first unread chapter")}</option>
            <option value="all">{t("All chapters")}</option>
            <option value="none">{t("Only new chapters")}</option>
          </Select>
        </Field>
        <div className="flex flex-col gap-2 md:pt-7">
          <Switch checked={o.categoryTags} disabled={disabled} onChange={(v) => save({ ...o, categoryTags: v })} label={t("Keep tags")} />
          <Switch checked={o.blockScanlators} disabled={disabled} onChange={(v) => save({ ...o, blockScanlators: v })} label={t("Keep excluded scanlators blocked")} />
        </div>
        <div className="flex flex-col gap-2 md:pt-7">
          <Switch checked={o.matchMetadata} disabled={disabled} onChange={(v) => save({ ...o, matchMetadata: v })} label={t("Link metadata (tracker ids, titles)")} />
          {readers.length > 0 && <Switch checked={o.pushProgress} disabled={disabled} onChange={(v) => save({ ...o, pushProgress: v })} label={t("Mark them read in Komga/Kavita once downloaded")} />}
        </div>
      </fieldset>
    </Card>
  );
}
