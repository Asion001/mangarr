import { t } from "../../lib/i18n/core";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, ChevronDown, Search, TriangleAlert } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { api, ApiError, apiUrl, unwrap, type S } from "../../api/client";
import { useChapters, useProfiles } from "../../api/queries";
import { Cover } from "../../components/Cover";
import { TitlePicker } from "../../components/TitlePicker";
import { Badge, Button, Card, EmptyState, ErrorBox, Field, Input, Loading, Modal, PageHeader, Segmented, Select, Spinner } from "../../components/ui";
import { useToast } from "../../lib/toast";
import { defaultModels, defaultPages, MAX_PAGES, modelLabel } from "./compareModels";
import { chapterText, processingText, reasonLabel, type Recycled } from "./recycle";

type Preview = S["PreviewResult"];
type Source = "library" | "recycled";
/** What a finished run was made of, so changing the form doesn't relabel its results. */
type Run = { pages: number[]; results: Record<string, Preview | Error | undefined>; models: string[] };
const ORIGINAL = "";

const stopRun = (token: string) => void api.DELETE("/api/v1/processing/preview/{token}", { params: { path: { token } } }).catch(() => undefined);
const recycledPage = (id: number, page: number) => apiUrl(`/api/v1/recycle-bin/${id}/pages/${page + 1}`);
const chapterPage = (id: number, page: number) => apiUrl(`/api/v1/read/chapters/${id}/pages/${page + 1}`, { w: 320 });

/** RecycledPicker finds a chapter file in the recycle bin by its title, with covers. */
function RecycledPicker({ item, onPick }: { item?: Recycled; onPick: (r: Recycled) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const { data, error } = useQuery({
    queryKey: ["recycle-bin", "compare", search],
    queryFn: () => unwrap(api.GET("/api/v1/recycle-bin", { params: { query: { q: search, page: 1, pageSize: 50 } } })),
    enabled: open,
  });
  const files = (data?.items ?? []).filter((r) => r.kind === "file");
  const row = (r: Recycled) => (
    <>
      <Cover src={recycledPage(r.id, 0)} alt="" className="aspect-[2/3] w-8 shrink-0 rounded" />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate font-medium">{[r.seriesTitle || t("Unknown series"), chapterText(r)].join(" · ")}</span>
        <span className="block truncate text-xs text-muted">{[reasonLabel(r.reason), processingText(r.file)].join(" · ")}</span>
      </span>
    </>
  );
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={t("File in the recycle bin")} onClick={() => setOpen(!open)} className="flex min-h-10 w-full items-center gap-2.5 rounded-md border border-border bg-bg px-2 py-1.5 text-sm">
        {item ? row(item) : <span className="flex-1 pl-1 text-left text-muted">{t("Pick a file…")}</span>}
        <ChevronDown className="size-3.5 shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute inset-x-0 z-30 mt-1 rounded-lg border border-border bg-panel-2 p-2 shadow-xl" onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input autoFocus type="search" aria-label={t("Search series or chapter")} placeholder={t("Search series or chapter")} className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {error && <div className="mt-2"><ErrorBox error={error} /></div>}
          <ul role="listbox" aria-label={t("Recycle bin")} className="mt-2 max-h-80 overflow-y-auto overscroll-contain rounded-lg border border-border bg-panel p-1">
            {files.map((r) => (
              <li key={r.id} role="option" aria-selected={r.id === item?.id}>
                <button type="button" onClick={() => (onPick(r), setOpen(false))} className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-panel-2">{row(r)}</button>
              </li>
            ))}
            {data && files.length === 0 && <li className="px-2.5 py-2 text-sm text-muted">{search ? t("No file matches “{query}”.", { query: search }) : t("The recycle bin is empty.")}</li>}
            {!data && !error && <li className="flex justify-center p-3"><Spinner /></li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** PagesModal picks which pages a run works on. */
function PagesModal({ count, src, value, onSave, onClose }: { count: number; src: (i: number) => string; value: number[]; onSave: (v: number[]) => void; onClose: () => void }) {
  const [picked, setPicked] = useState(value);
  const full = picked.length >= MAX_PAGES;
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title={t("Choose up to {n} pages", { n: MAX_PAGES })}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" disabled={!picked.length} onClick={() => (onSave([...picked].sort((a, b) => a - b)), onClose())}>{t("Use {n} pages", { n: picked.length })}</Button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
        {Array.from({ length: count }, (_, i) => {
          const on = picked.includes(i);
          return (
            <button key={i} type="button" aria-pressed={on} aria-label={t("Page {n}", { n: i + 1 })} disabled={!on && full} onClick={() => setPicked(on ? picked.filter((x) => x !== i) : [...picked, i])}
              className={clsx("relative overflow-hidden rounded border-2 bg-bg disabled:opacity-40", on ? "border-accent" : "border-border")}>
              <img src={src(i)} alt="" loading="lazy" className="aspect-[2/3] w-full object-cover" />
              <span className={clsx("absolute bottom-1 left-1 rounded px-1.5 text-xs", on ? "bg-primary text-white" : "bg-black/70 text-white")}>{i + 1}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/** Split lays the left picture over the right one, cut at a line that can be moved. */
function Split({ left, right, leftName, rightName, ratio }: { left: string; right: string; leftName: string; rightName: string; ratio: number }) {
  const [at, setAt] = useState(50);
  const [zoom, setZoom] = useState<"fit" | "width" | "2x">("width");
  const view = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // keep the line in sight when the picture gets wider than the frame
  useEffect(() => {
    const v = view.current;
    if (v) v.scrollLeft = (v.scrollWidth - v.clientWidth) / 2;
  }, [zoom]);
  const drag = (e: ReactPointerEvent) => {
    if (e.pointerType !== "mouse" || !(e.buttons & 1) || !box.current) return; // touch scrolls; the slider moves the line
    const r = box.current.getBoundingClientRect();
    setAt(Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100)));
  };
  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{t("Left: {left}. Right: {right}.", { left: leftName, right: rightName })}</p>
        <Segmented label={t("Zoom")} value={zoom} onChange={setZoom} options={[{ value: "fit", label: t("Fit screen") }, { value: "width", label: t("Fit width") }, { value: "2x", label: "2×" }]} />
      </div>
      <div ref={view} data-testid="split" className="max-h-[70vh] overflow-auto rounded-lg border border-border bg-bg">
        <div ref={box} onPointerDown={drag} onPointerMove={drag} className="relative mx-auto cursor-ew-resize select-none"
          style={{ aspectRatio: ratio, width: zoom === "2x" ? "200%" : zoom === "fit" ? `min(100%, calc(70vh * ${ratio}))` : "100%" }}>
          <img src={right} alt={rightName} draggable={false} className="absolute inset-0 size-full" />
          <img src={left} alt={leftName} draggable={false} className="absolute inset-0 size-full" style={{ clipPath: `inset(0 ${100 - at}% 0 0)` }} />
          <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-accent" style={{ left: `${at}%` }} />
        </div>
      </div>
      <label className="mt-3 flex items-center gap-3 text-sm text-muted">
        <span className="shrink-0">{t("Move the split")}</span>
        <input type="range" min={0} max={100} value={at} onChange={(e) => setAt(Number(e.target.value))} className="w-full accent-accent" />
      </label>
    </div>
  );
}

/** UseInProfile makes a model a profile's choice for black & white or color pages. */
function UseInProfile({ model }: { model: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: profiles } = useProfiles();
  const [chosen, setChosen] = useState(0);
  const profile = profiles?.find((p) => p.id === chosen) ?? profiles?.find((p) => p.isDefault) ?? profiles?.[0];
  const save = useMutation({
    mutationFn: (key: "model" | "colorModel") => {
      const config = { ...profile!.config, upscale: { ...profile!.config.upscale, [key]: model } };
      return unwrap(api.PUT("/api/v1/profiles/{id}", { params: { path: { id: profile!.id } }, body: { ...profile!, config } }));
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
      toast.success(p.config.upscale.enabled ? t("Saved. New chapters use it; chapters you already have stay as they are.") : t("Saved, but upscaling is off in this profile."));
    },
    onError: (e) => toast.fromError(e),
  });
  if (!profile) return null;
  return (
    <div className="mt-3 rounded-lg border border-border bg-panel p-3.5">
      <p className="mb-2 text-sm text-muted">{t("Use {model} in a profile", { model: modelLabel(model) })}</p>
      <Select aria-label={t("Profile")} value={profile.id} onChange={(e) => setChosen(Number(e.target.value))}>
        {profiles?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" loading={save.isPending && save.variables === "model"} disabled={save.isPending || profile.config.upscale.model === model} onClick={() => save.mutate("model")}>{t("For black & white")}</Button>
        <Button size="sm" loading={save.isPending && save.variables === "colorModel"} disabled={save.isPending || profile.config.upscale.colorModel === model} onClick={() => save.mutate("colorModel")}>{t("For color")}</Button>
      </div>
    </div>
  );
}

/** CompareModelsPage runs several upscale models on the same pages and shows any two side by side. */
export function CompareModelsPage() {
  const [params, setParams] = useSearchParams();
  const recycledId = Number(params.get("recycled")) || 0;
  const [source, setSource] = useState<Source>(recycledId ? "recycled" : "library");
  const [seriesId, setSeriesId] = useState(0);
  const [chapterId, setChapterId] = useState(0);
  const { data: chapters } = useChapters(seriesId);
  const withFiles = (chapters ?? []).filter((c) => c.file);
  const chapter = withFiles.find((c) => c.id === chapterId) ?? withFiles[0];
  const recycled = useQuery({
    queryKey: ["recycle-bin", "file", recycledId],
    queryFn: () => unwrap(api.GET("/api/v1/recycle-bin/{id}", { params: { path: { id: recycledId } } })),
    enabled: recycledId > 0,
    retry: false,
  });
  const file = source === "recycled" ? recycled.data : chapter;
  const key = file ? `${source}:${file.id}` : "";
  const count = source === "recycled" ? (recycled.data?.pageCount ?? 0) : (chapter?.file?.pageCount ?? 0);
  const src = (i: number) => (source === "recycled" ? recycledPage(recycledId, i) : chapterPage(chapter!.id, i));
  const [chosenPages, setChosenPages] = useState<{ key: string; pages: number[] }>({ key: "", pages: [] });
  const pages = useMemo(() => (chosenPages.key === key ? chosenPages.pages : defaultPages(count)), [chosenPages, key, count]);
  const [choosing, setChoosing] = useState(false);

  const { data: catalog, error: catalogError, isLoading } = useQuery({ queryKey: ["upscaler-models"], queryFn: () => unwrap(api.GET("/api/v1/upscalers/models")), retry: false });
  const { data: profiles } = useProfiles();
  const [target, setTarget] = useState(0);
  const targetName = catalog?.sources.find((s) => s.target === target)?.name;
  const models = useMemo(
    () => (catalog?.models ?? []).filter((m) => m.sources.some((s) => s.available && (!target || s.name === targetName))),
    [catalog, target, targetName],
  );
  const [ticked, setTicked] = useState<string[] | null>(null);
  const inUse = profiles?.find((p) => p.isDefault)?.config.upscale;
  const wanted = ticked ?? defaultModels(models, [inUse?.model ?? "", inUse?.colorModel ?? ""]);
  const chosen = models.map((m) => m.name).filter((n) => wanted.includes(n));
  const [noise, setNoise] = useState(1);

  const [run, setRun] = useState<Run | null>(null);
  const [working, setWorking] = useState("");
  const [sides, setSides] = useState<{ left: string; right: string }>({ left: ORIGINAL, right: ORIGINAL });
  const [shown, setShown] = useState(0);
  const current = useRef(0);
  // leaving the page stops what it runs
  const token = useRef("");
  const stop = () => {
    if (token.current) stopRun(token.current);
    token.current = "";
  };
  useEffect(() => () => ((current.current = -1), stop()), []);
  const cancel = () => (current.current++, stop(), setWorking(""));

  // a run waits for a busy worker, so the server answers at once and is asked until it is done
  const finish = async (p: Preview, id: number): Promise<Preview> => {
    if (current.current !== id) {
      stopRun(p.token); // stopped before the server answered
      return p;
    }
    token.current = p.token;
    let failures = 0;
    while (p.running && current.current === id) {
      await new Promise((done) => setTimeout(done, 1000));
      if (current.current !== id) break;
      try {
        p = await unwrap(api.GET("/api/v1/processing/preview/{token}", { params: { path: { token: p.token } } }));
        failures = 0;
      } catch (e) {
        // a dropped connection isn't the end of the run
        if (++failures > 5 || (e instanceof ApiError && e.status === 404)) throw e;
      }
    }
    if (current.current === id) token.current = "";
    if (p.error) throw new Error(p.error);
    return p;
  };

  const start = async () => {
    const id = ++current.current;
    const base: Run = { pages, models: chosen, results: {} };
    setRun(base);
    setShown(0);
    setSides({ left: ORIGINAL, right: ORIGINAL });
    let done = base;
    const good: string[] = [];
    // one after another: together they would slow each other down
    for (const name of chosen) {
      if (current.current !== id) return;
      setWorking(name);
      let result: Preview | Error;
      try {
        result = await unwrap(api.POST("/api/v1/processing/preview", {
          body: {
            ...(source === "recycled" ? { recycledId } : { chapterId: chapter!.id }),
            pageIndexes: pages,
            compare: { target },
            encode: { format: "keep", preset: "balanced", quality: 0, speed: 0, grayscale: false, progressive: false, minSavingsPct: 0, recycleOriginals: false },
            pages: { junkUnder: -1, removeJunk: false, maxWidth: 0, splitTall: false, splitRatio: 0, segmentRatio: 0 },
            upscale: { enabled: true, upscalerId: 0, minWidth: 1, maxWidth: 0, model: name, noise, format: "png", quality: 100 },
          },
        })).then((p) => finish(p, id));
      } catch (e) {
        result = e instanceof Error ? e : new Error(String(e));
      }
      if (current.current !== id) return;
      done = { ...done, results: { ...done.results, [name]: result } };
      setRun(done);
      if (!(result instanceof Error)) {
        good.push(name);
        if (good.length === 1) setSides({ left: ORIGINAL, right: name });
        if (good.length === 2) setSides({ left: good[0], right: good[1] });
      }
    }
    setWorking("");
  };

  const results = run ? run.models.flatMap((name) => { const r = run.results[name]; return r && !(r instanceof Error) ? [{ name, r }] : []; }) : [];
  const first = results[0]?.r;
  const picture = (name: string) => {
    if (!first) return "";
    const r = name === ORIGINAL ? first : results.find((x) => x.name === name)?.r;
    return r ? apiUrl(`/api/v1/processing/preview/${r.token}/${shown}/${name === ORIGINAL ? "original" : "encoded"}`) : "";
  };
  const sideName = (name: string) => (name === ORIGINAL ? t("Original") : modelLabel(name));
  const page = first?.pages[shown];
  const featured = sides.right !== ORIGINAL ? sides.right : sides.left;
  const busy = results.some(({ r }) => r.busy);

  const resultRow = (name: string, note: ReactNode, ready: boolean) => (
    <div key={name || "original"} className={clsx("flex items-center gap-2 rounded-lg border bg-panel px-3 py-2.5", ready && (sides.left === name || sides.right === name) ? "border-primary" : "border-border")}>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{sideName(name)}</span>
        <span className="block text-xs text-muted">{note}</span>
      </span>
      {ready && (["left", "right"] as const).map((side) => (
        <Button key={side} size="sm" variant={sides[side] === name ? "primary" : "secondary"} aria-pressed={sides[side] === name} aria-label={side === "left" ? t("Show {model} on the left", { model: sideName(name) }) : t("Show {model} on the right", { model: sideName(name) })} onClick={() => setSides({ ...sides, [side]: name })}>
          {side === "left" ? t("Left") : t("Right")}
        </Button>
      ))}
    </div>
  );

  return (
    <>
      <PageHeader title={t("Compare models")} subtitle={t("Try upscale models on your own pages. Nothing in the library changes.")} />
      <Card>
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{t("Pages")}</h2>
              <Segmented label={t("Take pages from")} value={source} onChange={setSource} options={[{ value: "library", label: t("Library") }, { value: "recycled", label: t("Recycle bin") }]} />
            </div>
            {source === "library" ? (
              <div className="flex flex-wrap items-end gap-2">
                <TitlePicker className="min-w-48 flex-1" placeholder={t("Pick a series…")} value={seriesId} onChange={(id) => (setSeriesId(id), setChapterId(0))} />
                <Select aria-label={t("Chapter")} className="w-32" disabled={!withFiles.length} value={chapter?.id ?? 0} onChange={(e) => setChapterId(Number(e.target.value))}>
                  {withFiles.map((c) => <option key={c.id} value={c.id}>{t("Ch. {number}", { number: c.number })}</option>)}
                </Select>
              </div>
            ) : (
              <RecycledPicker item={recycled.data} onPick={(r) => setParams({ recycled: String(r.id) }, { replace: true })} />
            )}
            {source === "recycled" && recycled.error && <div className="mt-2"><ErrorBox error={recycled.error} /></div>}
            {source === "library" && seriesId > 0 && chapters && !withFiles.length && <p className="mt-2 text-sm text-muted">{t("This title has no downloaded chapters.")}</p>}
            {source === "library" && chapter?.file?.upscaled && (
              <p className="mt-2 text-xs text-warn">{t("This file is already upscaled, so models differ less on it. An older file in the recycle bin is a better test.")}</p>
            )}
            {file && count > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {pages.map((i) => <img key={i} src={src(i)} alt={t("Page {n}", { n: i + 1 })} className="h-[4.5rem] w-12 rounded border border-border object-cover" />)}
                <Button onClick={() => setChoosing(true)}>{t("Choose pages")}</Button>
              </div>
            )}
          </section>
          <section className="min-w-0">
            <h2 className="mb-3 text-sm font-semibold">{t("Models")}</h2>
            {isLoading && <Loading />}
            {catalogError && <ErrorBox error={catalogError} />}
            {catalog && !models.length && (
              <p className="flex gap-2 text-sm text-warn"><TriangleAlert className="size-4 shrink-0" /><span>{t("No upscaler is available right now")} · <Link to="/system/workers" className="font-semibold text-accent-2 hover:underline">{t("Open Workers")}</Link></span></p>
            )}
            <div className="flex flex-wrap gap-2">
              {models.map((m) => {
                const on = chosen.includes(m.name);
                return (
                  <button key={m.name} type="button" aria-pressed={on} title={m.description} onClick={() => setTicked(on ? chosen.filter((x) => x !== m.name) : [...chosen, m.name])}
                    className={clsx("inline-flex min-h-9 items-center gap-2 rounded-md border px-3 text-sm", on ? "border-primary bg-accent/10" : "border-border text-muted hover:text-fg")}>
                    {on && <Check className="size-3.5 text-accent-2" />}
                    {modelLabel(m.name)}
                    {m.test && <Badge tone="info">{t("Test")}</Badge>}
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex flex-wrap items-end gap-3">
              <Field label={t("Run on")} className="w-44">
                <Select aria-label={t("Run on")} value={target} onChange={(e) => setTarget(Number(e.target.value))}>
                  <option value={0}>{t("Best available")}</option>
                  {catalog?.sources.filter((s) => s.target !== 0).map((s) => (
                    <option key={s.target} value={s.target} disabled={!s.available}>{s.available ? s.name : `${s.name} (${t("offline")})`}</option>
                  ))}
                </Select>
              </Field>
              <Field label={t("Noise reduction")} className="w-32">
                <Select aria-label={t("Noise reduction")} value={noise} onChange={(e) => setNoise(Number(e.target.value))}>
                  <option value={-1}>{t("Off")}</option>
                  {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
                </Select>
              </Field>
              <span className="flex-1" />
              {working && <Button onClick={cancel}>{t("Stop")}</Button>}
              <Button variant="primary" loading={!!working} disabled={!file || !pages.length || !chosen.length} onClick={() => void start()}>
                {t("Run: {models} × {pages}", { models: t("{n} models", { n: chosen.length }), pages: t("{n} pages", { n: pages.length }) })}
              </Button>
            </div>
          </section>
        </div>
      </Card>

      {run ? (
        <div className="mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="min-w-0">
            {page && first ? (
              <>
                {first.pages.length > 1 && (
                  <div className="mb-3 flex flex-wrap gap-2">
                    {first.pages.map((p, i) => (
                      <Button key={i} size="sm" aria-pressed={i === shown} variant={i === shown ? "primary" : "secondary"} onClick={() => setShown(i)}>{t("Page {n}", { n: (run.pages[p.index] ?? p.index) + 1 })}</Button>
                    ))}
                  </div>
                )}
                <Split left={picture(sides.left)} right={picture(sides.right)} leftName={sideName(sides.left)} rightName={sideName(sides.right)} ratio={page.width / Math.max(page.height, 1)} />
              </>
            ) : (
              <div className="flex min-h-60 items-center justify-center rounded-lg border border-border text-sm text-muted">
                {working ? <span className="flex items-center gap-2"><Spinner />{t("Running {model}…", { model: modelLabel(working) })}</span> : t("No model finished. See why on the right.")}
              </div>
            )}
          </div>
          <aside className="min-w-0">
            <h2 className="mb-3 text-sm font-semibold">{t("Results")}</h2>
            <div className="flex flex-col gap-2" aria-live="polite">
              {page && resultRow(ORIGINAL, `${page.width} × ${page.height}`, true)}
              {run.models.map((name) => {
                const r = run.results[name];
                if (r instanceof Error) return resultRow(name, <span className="text-err">{r instanceof ApiError ? r.message : String(r.message)}</span>, false);
                if (!r) return resultRow(name, name === working ? t("Running, or waiting for a busy worker…") : working ? t("Waiting") : t("Stopped"), false);
                const p = r.pages[shown];
                const scale = p?.width ? Math.round((p.resultWidth / p.width) * 10) / 10 : 0;
                return resultRow(name, t("{scale}× · {seconds} s a page", { scale, seconds: (r.upscaleSeconds / Math.max(r.pages.length, 1)).toFixed(1) }), true);
              })}
            </div>
            {busy && <p className="mt-2 text-xs text-warn">{t("An upscaler was also processing chapters, so these times are longer than usual.")}</p>}
            {featured !== ORIGINAL && <UseInProfile model={featured} />}
          </aside>
        </div>
      ) : (
        <div className="mt-5"><EmptyState title={t("Nothing to compare yet")}>{t("Pick pages and at least one model, then run them.")}</EmptyState></div>
      )}
      {choosing && file && <PagesModal count={count} src={src} value={pages} onSave={(v) => setChosenPages({ key, pages: v })} onClose={() => setChoosing(false)} />}
    </>
  );
}
