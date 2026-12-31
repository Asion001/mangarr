import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Button, Card, Field, Input, PageHeader, Progress, SecretInput, TextButton } from "../../components/ui";
import { bytes } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import { useToast } from "../../lib/toast";
import { uploadFile } from "../../lib/uploadFile";

/** ImportMangarrPage starts an import of another Mangarr server's library. */
export function ImportMangarrPage() {
  return (
    <>
      <Link to="/import" className="mb-2 inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
        <ArrowLeft className="size-3.5" /> {t("Imports")}
      </Link>
      <PageHeader title={t("Another Mangarr server")} subtitle={t("Bring over its titles, chapter files and everyone's reading progress")} />
      <MangarrCard />
    </>
  );
}

/** MangarrCard connects to another Mangarr server, or takes its library file or backup. */
export function MangarrCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [sent, setSent] = useState<{ done: number; total: number } | null>(null);
  const open = (imp: S["ImportResource"]) => {
    qc.invalidateQueries({ queryKey: ["imports"] });
    nav(`/import/${imp.id}`);
  };
  const connect = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/imports/mangarr", { body: { url: url.trim(), apiKey: apiKey.trim() } })),
    onSuccess: open,
    onError: (e) => toast.fromError(e, t("Couldn't connect")),
  });
  const upload = async (f: File) => {
    setSent({ done: 0, total: f.size });
    try {
      open(await uploadFile<S["ImportResource"]>(`/api/v1/imports/mangarr/file?fileName=${encodeURIComponent(f.name)}`, f, (done, total) => setSent({ done, total })));
    } catch (e) {
      toast.fromError(e, t("Couldn't read the file"));
    } finally {
      setSent(null);
      if (file.current) file.current.value = "";
    }
  };
  const busy = connect.isPending || !!sent;
  return (
    <Card title={t("Connect to the server")}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && url.trim() && apiKey.trim()) connect.mutate();
        }}
      >
        <ConnectionFields url={url} setUrl={setUrl} apiKey={apiKey} setApiKey={setApiKey} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" variant="primary" loading={connect.isPending} disabled={busy || !url.trim() || !apiKey.trim()}>{t("Connect")}</Button>
          <span className="text-sm text-muted">{t("Nothing is added until you review the titles and start the import.")}</span>
        </div>
      </form>
      <div className="mt-4 border-t border-border pt-4 text-sm text-muted">
        {t("Can't reach it from here?")}{" "}
        <TextButton disabled={busy} onClick={() => file.current?.click()}>{t("Choose a file")}</TextButton>{" "}
        {t("from System, Backups on the other server: a backup, or a smaller library file. Both are .zip archives with the titles and progress, and chapters are downloaded again from their sources.")}
        <input ref={file} type="file" hidden accept=".zip,application/zip" aria-label={t("Library file or backup")} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        {sent && (
          <div className="mt-3 space-y-1.5">
            <div className="flex justify-between text-xs">
              <span>{sent.done < sent.total ? t("Uploading the file…") : t("Reading the library…")}</span>
              <span className="tabular-nums">{bytes(sent.done)} / {bytes(sent.total)}</span>
            </div>
            <Progress value={sent.total ? (100 * sent.done) / sent.total : 0} />
          </div>
        )}
      </div>
    </Card>
  );
}

/** ConnectionFields ask for the other server's address and API key. */
export function ConnectionFields({ url, setUrl, apiKey, setApiKey }: { url: string; setUrl: (v: string) => void; apiKey: string; setApiKey: (v: string) => void }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label={t("Address")} help={t("Any address this server can open, also one in your own network.")}>
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://manga.example.com:25600" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </Field>
      <Field label={t("API key")} help={t("On the other server it is under Settings, General. It is kept only until the chapters are copied, then deleted.")}>
        <SecretInput value={apiKey} onChange={setApiKey} />
      </Field>
    </div>
  );
}
