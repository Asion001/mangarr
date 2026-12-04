import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Search, Users as UsersIcon, X } from "lucide-react";
import clsx from "clsx";
import { api, unwrap, type S } from "../api/client";
import { useUsers } from "../api/queries";
import { t } from "../lib/i18n/core";
import { languageName } from "../lib/format";
import { useToast } from "../lib/toast";
import { Button, ErrorBox, IconButton, Input, Loading, Modal } from "./ui";

type Library = S["LibraryAccessLibrary"];
type Entry = S["LibraryAccessEntry"];

export const useLibraryAccess = () => useQuery({ queryKey: ["library-access"], queryFn: () => unwrap(api.GET("/api/v1/library-access")) });
export const useGroupList = () => useQuery({ queryKey: ["users", "groups"], queryFn: () => unwrap(api.GET("/api/v1/groups")) });

/** libraryName is a library's name, else its folder's. */
export function libraryName(lib: { path: string; name?: string }) {
  return lib.name || lib.path.replace(/\/+$/, "").split("/").pop() || lib.path;
}

/** languagesLabel sums up an entry's languages ("All of the library's languages", "English only"…). */
export function languagesLabel(langs: string[]) {
  if (langs.length === 0) return t("All of the library's languages");
  if (langs.length === 1) return t("{language} only", { language: languageName(langs[0]) });
  return langs.map(languageName).join(", ");
}

/**
 * LanguagesButton opens the language menu of one access entry: all of the
 * library's languages, or only some of the ones its titles are in.
 */
export function LanguagesButton({ library, value, onChange, heading }: { library: Library | undefined; value: string[]; onChange: (v: string[]) => void; heading: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // close the menu, not the dialog it sits in
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  // the library's languages, and any the entry keeps that it holds no titles in
  const options = [...(library?.languages ?? [])];
  for (const l of value) if (!options.some((o) => o.language === l)) options.push({ language: l, titles: 0 });
  const only = value.length > 0;
  return (
    <div ref={ref} className="relative inline-block">
      <Button aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {languagesLabel(value)}
        <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div id={id} role="dialog" aria-label={heading} className="absolute right-0 z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-panel-2 p-2 shadow-xl">
          <div className="px-2 pb-2 pt-1 text-xs text-muted">{heading}</div>
          <label className={clsx("flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm", !only && "bg-border")}>
            <input type="radio" className="size-4 accent-accent" checked={!only} onChange={() => onChange([])} />
            {t("All of the library's languages")}
          </label>
          <label className={clsx("flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-2 text-sm", only && "bg-border")}>
            <input type="radio" className="size-4 accent-accent" checked={only} disabled={options.length === 0} onChange={() => options[0] && onChange([options[0].language])} />
            {t("Only these")}
          </label>
          {options.length === 0 ? (
            <p className="px-2 py-1 pl-9 text-xs text-muted">{t("No titles here yet.")}</p>
          ) : (
            <div className="flex flex-col pl-9">
              {options.map((o) => (
                <label key={o.language} className="flex cursor-pointer items-center gap-2.5 py-1.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={value.includes(o.language)}
                    onChange={(e) => onChange(e.target.checked ? [...value, o.language] : value.filter((x) => x !== o.language))}
                  />
                  {languageName(o.language)}
                  {o.titles > 0 && <span className="text-xs text-muted">{o.titles}</span>}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** LibraryAccessModal sets who sees one library. */
export function LibraryAccessModal({ folderId, onClose }: { folderId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: overview, isLoading } = useLibraryAccess();
  const library = overview?.libraries.find((l) => l.id === folderId);
  const [restricted, setRestricted] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!overview || entries !== null) return;
    setRestricted(library?.restricted ?? false);
    setEntries(accessEntries(overview, folderId));
  }, [overview, entries, library, folderId]);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await unwrap(api.PUT("/api/v1/rootfolders/{id}/access", { params: { path: { id: folderId } }, body: { restricted: !!restricted, entries: entries ?? [] } }));
      qc.invalidateQueries({ queryKey: ["library-access"] });
      qc.invalidateQueries({ queryKey: ["rootfolders"] });
      toast.success(t("Saved"));
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };
  const title = library ? t("Who sees {library}", { library: libraryName(library) }) : t("Who sees it");
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" loading={saving} disabled={entries === null} onClick={save}>{t("Save")}</Button>
        </>
      }
    >
      {isLoading || entries === null ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-4">
          <AccessFields library={library} restricted={!!restricted} onRestricted={setRestricted} entries={entries} onEntries={setEntries} />
          {error !== null && <ErrorBox error={error} />}
        </div>
      )}
    </Modal>
  );
}

/** accessEntries is one library's access list from the overview. */
export function accessEntries(overview: S["LibraryAccessOverview"], folderId: number): Entry[] {
  return overview.entries.filter((e) => e.rootFolderId === folderId).map(({ groupId, userId, languages }) => ({ groupId, userId, languages }));
}

/**
 * AccessFields edits who sees a library: everyone or only the listed groups
 * and users, and the languages each of them sees there.
 */
export function AccessFields({ library, restricted, onRestricted, entries, onEntries }: { library: Library | undefined; restricted: boolean; onRestricted: (v: boolean) => void; entries: Entry[]; onEntries: (v: Entry[]) => void }) {
  const { data: groups } = useGroupList();
  const { data: users } = useUsers();
  const [query, setQuery] = useState("");
  const list = entries;
  const groupOf = (id?: number) => groups?.find((g) => g.id === id);
  const userOf = (id?: number) => users?.find((u) => u.id === id);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const out: { key: string; entry: Entry; name: string; detail: string }[] = [];
    for (const g of groups ?? []) {
      if (g.builtin === "admins" || !g.name.toLowerCase().includes(q) || list.some((e) => e.groupId === g.id)) continue;
      out.push({ key: `g${g.id}`, entry: { groupId: g.id, languages: [] }, name: g.name, detail: t("Group · {count} users", { count: g.members }) });
    }
    for (const u of users ?? []) {
      const name = u.displayName || u.username;
      if (!(name.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)) || list.some((e) => e.userId === u.id)) continue;
      out.push({ key: `u${u.id}`, entry: { userId: u.id, languages: [] }, name, detail: t("User · {group}", { group: groupOf(u.groupId)?.name ?? "" }) });
    }
    return out.slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, groups, users, list]);
  const [active, setActive] = useState(0);
  const add = (e: Entry) => {
    onEntries([...list, e]);
    setQuery("");
    setActive(0);
  };
  const radioName = useId();
  return (
    <>
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">{t("Who sees it")}</legend>
        {[
          { value: false, label: t("Everyone"), help: t("Every user. Add someone below only to narrow their languages.") },
          { value: true, label: t("Only these groups and users"), help: t("Nobody else sees its titles anywhere.") },
        ].map((o) => (
          <label key={String(o.value)} className={clsx("flex cursor-pointer items-start gap-2.5 rounded-lg border p-3", restricted === o.value ? "border-accent bg-accent/10" : "border-border")}>
            <input type="radio" name={radioName} className="mt-0.5 size-4 accent-accent" checked={restricted === o.value} onChange={() => onRestricted(o.value)} />
            <span>
              <span className="block font-semibold">{o.label}</span>
              <span className="text-xs text-muted">{o.help}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {list.length > 0 && (
        <ul className="rounded-lg border border-border">
          {list.map((e, i) => {
            const g = groupOf(e.groupId);
            const u = userOf(e.userId);
            const name = g?.name ?? (u ? u.displayName || u.username : "—");
            return (
              <li key={e.groupId ? `g${e.groupId}` : `u${e.userId}`} className={clsx("flex flex-wrap items-center gap-3 p-3", i > 0 && "border-t border-border")}>
                <span className="flex min-w-48 flex-1 items-center gap-2.5">
                  <span aria-hidden className={clsx("inline-flex size-8 items-center justify-center bg-panel-2 font-bold text-muted", g ? "rounded-lg" : "rounded-full")}>
                    {g ? <UsersIcon className="size-4" /> : name.slice(0, 1).toUpperCase()}
                  </span>
                  <span>
                    <span className="block font-semibold">{name}</span>
                    <span className="text-xs text-muted">
                      {g ? t("Group · {count} users", { count: g.members }) : t("User · in the {group} group", { group: groupOf(u?.groupId)?.name ?? "" })}
                    </span>
                  </span>
                </span>
                <LanguagesButton
                  library={library}
                  value={e.languages}
                  heading={t("Languages for {name} in {library}", { name, library: library ? libraryName(library) : "" })}
                  onChange={(languages) => onEntries(list.map((x, j) => (j === i ? { ...x, languages } : x)))}
                />
                <IconButton title={t("Remove {name}", { name })} onClick={() => onEntries(list.filter((_, j) => j !== i))}>
                  <X className="size-4" />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}

      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input
          className="pl-9"
          role="combobox"
          aria-expanded={matches.length > 0}
          aria-controls="library-access-matches"
          aria-label={t("Add a group or user")}
          placeholder={t("Add a group or user…")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setActive(Math.min(active + 1, matches.length - 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setActive(Math.max(active - 1, 0)));
            else if (e.key === "Enter" && matches[active]) (e.preventDefault(), add(matches[active].entry));
          }}
        />
        {matches.length > 0 && (
          <ul id="library-access-matches" role="listbox" aria-label={t("Matches")} className="absolute z-20 mt-1 w-full rounded-lg border border-border bg-panel-2 p-1 shadow-xl">
            {matches.map((m, i) => (
              <li key={m.key} role="option" aria-selected={i === active} onMouseDown={(e) => (e.preventDefault(), add(m.entry))} onMouseEnter={() => setActive(i)} className={clsx("cursor-pointer rounded-md px-3 py-2 text-sm", i === active && "bg-border")}>
                <span className="font-semibold">{m.name}</span> <span className="text-muted">· {m.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-xs text-muted">{t("A user listed here replaces what their group gets in this library. Admins and people who edit the library see everything.")}</p>
    </>
  );
}

/**
 * MemberLibraries is the Libraries section of the group and user editors:
 * each library, whether the group or user sees it, and in which languages.
 * Changes apply at once.
 */
export function MemberLibraries({ groupId, userId, name }: { groupId: number; userId?: number; name: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: overview, isLoading } = useLibraryAccess();
  const { data: groups } = useGroupList();
  const groupName = groups?.find((g) => g.id === groupId)?.name ?? "";
  const apply = async (call: Promise<{ error?: unknown; response: Response }>) => {
    try {
      await unwrap(call);
    } catch (e) {
      toast.fromError(e);
    }
    qc.invalidateQueries({ queryKey: ["library-access"] });
  };
  const set = (lib: Library, languages: string[]) =>
    apply(api.PUT("/api/v1/library-access/entry", { body: { rootFolderId: lib.id, ...(userId ? { userId } : { groupId }), languages } }));
  const drop = (lib: Library) =>
    apply(api.DELETE("/api/v1/library-access/entry", { params: { query: { rootFolderId: lib.id, ...(userId ? { userId } : { groupId }) } } }));
  if (isLoading || !overview) return <Loading />;
  if (overview.libraries.length === 0) return <p className="text-sm text-muted">{t("No libraries yet.")}</p>;
  const entryOf = (lib: Library, by: { groupId?: number; userId?: number }) =>
    overview.entries.find((e) => e.rootFolderId === lib.id && (by.userId ? e.userId === by.userId : e.groupId === by.groupId));
  return (
    <ul className="rounded-lg border border-border">
      {overview.libraries.map((lib, i) => {
        const own = entryOf(lib, userId ? { userId } : { groupId });
        const fromGroup = userId ? entryOf(lib, { groupId }) : undefined;
        const heading = t("Languages for {name} in {library}", { name, library: libraryName(lib) });
        const groupSees = !lib.restricted || !!fromGroup;
        return (
          <li key={lib.id} className={clsx("flex flex-wrap items-center gap-2.5 p-3", i > 0 && "border-t border-border", userId && own && "bg-accent/5")}>
            {userId ? (
              <>
                <span className="min-w-40 flex-1">
                  <span className="block font-semibold">{libraryName(lib)}</span>
                  <span className="text-xs text-muted">
                    {own
                      ? t("Set for {name}", { name })
                      : groupSees
                        ? t("From {group}: {languages}", { group: groupName, languages: languagesLabel(fromGroup?.languages ?? []) })
                        : t("From {group}: not visible", { group: groupName })}
                  </span>
                </span>
                {own ? (
                  <>
                    <LanguagesButton library={lib} value={own.languages} heading={heading} onChange={(v) => set(lib, v)} />
                    <Button variant="ghost" onClick={() => drop(lib)}>{t("Use group's")}</Button>
                  </>
                ) : (
                  <Button variant="ghost" onClick={() => set(lib, fromGroup?.languages ?? [])}>{t("Set for {name}", { name })}</Button>
                )}
              </>
            ) : (
              <>
                <label className={clsx("flex min-w-40 flex-1 items-center gap-2.5", lib.restricted && "cursor-pointer")}>
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={!lib.restricted || !!own}
                    disabled={!lib.restricted}
                    onChange={(e) => (e.target.checked ? set(lib, []) : drop(lib))}
                  />
                  <span>
                    <span className="block font-semibold">{libraryName(lib)}</span>
                    <span className="text-xs text-muted">{lib.restricted ? t("Only listed groups and users") : t("Everyone sees it")}</span>
                  </span>
                </label>
                {!lib.restricted || own ? (
                  <LanguagesButton library={lib} value={own?.languages ?? []} heading={heading} onChange={(v) => (v.length === 0 && !lib.restricted ? drop(lib) : set(lib, v))} />
                ) : (
                  <span className="text-sm text-muted">{t("Not visible")}</span>
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
