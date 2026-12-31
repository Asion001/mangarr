import { useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { S } from "../../api/client";
import { Panel } from "../../components/Panel";
import { Button } from "../../components/ui";
import { t } from "../../lib/i18n/core";

/** SourceProblems says in one line that sources didn't answer; pressing it tells which and why. */
export function SourceProblems({ errors, retry, busy }: { errors: S["DiscoverSourceError"][]; retry: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  if (!errors.length) return null;
  const said = errors.length === 1 ? t("1 source didn’t answer") : t("{count} sources didn’t answer", { count: errors.length });
  return (
    <div ref={box} className="w-fit">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} className="inline-flex min-h-7 items-center gap-1.5 text-sm font-medium text-warn hover:underline max-md:min-h-10"><TriangleAlert aria-hidden className="size-4" />{said}</button>
      {open && (
        <Panel title={said} anchor={box} align="left" onClose={() => setOpen(false)} className="w-88 p-4">
          <ul className="space-y-2 text-sm">{errors.map((e) => <li key={e.source}><span className="font-medium">{e.name}</span><span className="block break-words text-xs text-muted">{e.error}</span></li>)}</ul>
          <Button size="sm" className="mt-4 max-md:h-11!" loading={busy} onClick={() => { setOpen(false); retry(); }}>{t("Retry sources")}</Button>
        </Panel>
      )}
    </div>
  );
}
