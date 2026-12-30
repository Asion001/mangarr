import { t as tr, t } from "../../lib/i18n/core";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, unwrap, type ModuleResource, type S } from "../../api/client";
import { followCommand } from "../../api/queries";
import { Badge, Button, ErrorBox, Loading, Modal, Select } from "../../components/ui";
import { DataList } from "../../components/list/DataList";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useToast } from "../../lib/toast";

type Row = S["SwitchRow"];

/**
 * SwitchEngine moves a library's source links from one source module to
 * another — off Suwayomi and onto mangarr's own sites, usually. Catalogs both
 * modules know by the same id move; the rest are named and left alone.
 */
export function SwitchEngine({ modules, from, onClose }: { modules: ModuleResource[]; from: ModuleResource; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const others = modules.filter((m) => m.id !== from.id);
  const [toId, setToId] = useState(others[0]?.id ?? 0);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const plan = async (dryRun: boolean) => {
    if (!toId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await unwrap(
        api.POST("/api/v1/series/sources/switch", { body: { fromModuleId: from.id, toModuleId: toId, dryRun } }),
      );
      setRows(r.rows);
      if (!dryRun) {
        qc.invalidateQueries({ queryKey: ["series"] });
        toast.info(tr("Switching in the background"), tr("You'll get the result here when it's done."));
        if (r.command) void followCommand(r.command.id, tr("Switch engine"), toast, () => qc.invalidateQueries({ queryKey: ["series"] }));
        onClose();
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    setRows(null);
  }, [toId]);

  const moving = (rows ?? []).filter((r) => r.moves).reduce((n, r) => n + r.links, 0);
  return (
    <Modal
      open
      onClose={onClose}
      title={t("Switch engine")}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button disabled={!toId || busy} onClick={() => plan(true)}>{t("Preview")}</Button>
          <Button variant="primary" disabled={!toId || busy || !moving} onClick={() => plan(false)}>{t("Move") + " "}{moving || ""}{" " + t("links")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">{t("Move links from")}</span>
          <Badge>{from.name}</Badge>
          <span className="text-muted">{t("to")}</span>
          <Select className="w-48" value={toId} onChange={(e) => setToId(Number(e.target.value))}>
            {others.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </div>
        <p className="text-xs text-muted">{t("A link moves when both modules know the catalog by the same id, which is the case wherever a site is built in under the id its extension has. Nothing is re-matched and no file is touched: the manga is identified by its catalog and its address, and the engine's own ids are dropped on the way.")}</p>
        {error ? <ErrorBox error={error} /> : null}
        {busy && <Loading />}
        {rows && <Plan rows={rows} />}
      </div>
    </Modal>
  );
}

/** Plan says which catalogs move, and why the others don't. */
function Plan({ rows }: { rows: Row[] }) {
  const columns: Column<Row>[] = [
    { id: "catalog", label: t("Catalog"), text: (r) => r.catalog, sort: (r) => r.catalog, cell: (r) => <span className={r.moves ? undefined : "opacity-70"}>{r.catalog}</span> },
    { id: "titles", label: t("Titles"), text: (r) => r.series.toLocaleString(), sort: (r) => r.series, desc: true, right: true },
    { id: "result", label: t("Result"), text: (r) => (r.moves ? t("moves") : (r.reason ?? "")), sort: (r) => Number(r.moves), desc: true, cell: (r) => (r.moves ? <Badge tone="ok">{t("moves")}</Badge> : <span className="text-xs text-muted">{r.reason}</span>) },
  ];
  const view = useListView<Row>({ id: "switch-engine", param: "", columns, shown: ["titles", "result"] });
  const source = useLocalList(view, { rows, rowKey: (r) => r.sourceId });
  return <DataList view={view} source={source} search={false} fill={false} rowKey={(r) => r.sourceId} label={t("Catalogs")} count={(n) => t("{count} catalogs", { count: n })} empty={<p className="text-sm text-muted">{t("This module has no linked series.")}</p>} />;
}
