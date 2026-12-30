import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { api, unwrap, type S } from "../../api/client";
import { Button, Field, SecretInput } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { date, relative } from "../../lib/format";
import { label, t } from "../../lib/i18n/core";
import { useToast } from "../../lib/toast";

export type SourceSignIn = S["SourceSignIn"];

/** useSourceAccounts lists the catalogs that take an account, by "moduleId:sourceId" (admins only). */
export function useSourceAccounts() {
  const { isAdmin } = useAccount();
  const { data } = useQuery({ queryKey: ["source-accounts"], queryFn: () => unwrap(api.GET("/api/v1/sources/accounts")), enabled: isAdmin, staleTime: 30_000 });
  return new Map((Array.isArray(data) ? data : []).map((a) => [`${a.moduleId}:${a.sourceId}`, a]));
}

/** requestsFailing says how badly a source answers lately. */
export const requestsFailing = (h: { requests: number; failures: number }) => t("{pct}% of requests failed in the last 24 hours", { pct: Math.round((h.failures / Math.max(1, h.requests)) * 100) });

/** needAccountText says how many series a site shows to signed-in accounts only. */
export const needAccountText = (n: number) => (n === 1 ? t("1 series needs an account") : t("{n} series need an account", { n }));

/**
 * SourceAccount is the account a catalog is read with: one for the whole
 * server. The sign-in is only ever sent, never shown again.
 */
export function SourceAccount({ account, waiting, startOpen }: { account: SourceSignIn; waiting: number; startOpen?: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(!!startOpen && account.state !== "ok");
  const [secret, setSecret] = useState("");
  const params = { path: { moduleId: account.moduleId, sourceId: account.sourceId } };
  const site = account.name;
  const refresh = () => Promise.all(["source-accounts", "catalogs-health", "health", "series"].map((k) => qc.invalidateQueries({ queryKey: [k] })));

  const signIn = useMutation({
    mutationFn: () => unwrap(api.PUT("/api/v1/sources/{moduleId}/{sourceId}/account", { params, body: { signIn: secret.trim() } })),
    onSuccess: (got) => {
      setSecret("");
      setOpen(false);
      toast.success(got.user ? t("Signed in as {name}", { name: got.user }) : t("Signed in"), waiting ? t("Checking the series that needed the account…") : undefined);
      void refresh();
    },
    onError: (e) => toast.fromError(e, t("Couldn't sign in")),
  });
  const check = async () => {
    try {
      const got = await unwrap(api.POST("/api/v1/sources/{moduleId}/{sourceId}/account/check", { params }));
      if (got.state === "ok") toast.success(t("The sign-in works"));
      await refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const signOut = async () => {
    try {
      await unwrap(api.DELETE("/api/v1/sources/{moduleId}/{sourceId}/account", { params }));
      await refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };

  const status = (tone: "ok" | "warn" | "err", title: string, text?: ReactNode) => (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 text-sm font-medium">
        <span aria-hidden="true" className={clsx("size-2 shrink-0 rounded-full", { ok: "bg-ok", warn: "bg-warn", err: "bg-err" }[tone])} />
        {title}
      </div>
      {text && <p className="text-xs text-muted">{text}</p>}
    </div>
  );

  return (
    <section aria-label={t("Account")} className="flex flex-col gap-3 rounded-lg border border-border bg-panel-2/40 p-3.5">
      <h3 className="text-sm font-semibold">{t("Account")}</h3>
      {account.state === "ok" &&
        status(
          "ok",
          account.user ? t("Signed in as {name}", { name: account.user }) : t("Signed in"),
          <>
            {[account.checkedAt && t("Checked {when}", { when: relative(account.checkedAt) }), account.expiresAt && t("Sign-in expires {date}", { date: date(account.expiresAt) })].filter(Boolean).join(" · ")}
            {waiting > 0 && <span className="mt-1 block text-warn">{t("Series {site} doesn't show to this account: {n}.", { site, n: waiting })}</span>}
          </>,
        )}
      {account.state === "expired" &&
        status(
          "err",
          t("Sign-in expired {when}", { when: relative(account.expiredAt) }),
          [
            t("{site} works as a guest until you sign in again.", { site }),
            waiting === 1 && t("1 series that needs the account is waiting, and isn't counted as failing."),
            waiting > 1 && t("{n} series that need the account are waiting, and aren't counted as failing.", { n: waiting }),
          ]
            .filter(Boolean)
            .join(" "),
        )}
      {account.state === "none" &&
        status(
          "warn",
          t("Not signed in"),
          [
            t("{site} hides some titles from guests.", { site }),
            waiting > 0 && t("{n} of your series can't be opened without an account.", { n: waiting }),
            t("Everything else works as before."),
          ]
            .filter(Boolean)
            .join(" "),
        )}

      {open ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (secret.trim() && !signIn.isPending) signIn.mutate();
          }}
        >
          <Field label={label(account.field)} help={t("Saved on this server, sent only to {site}, and never shown again. Your password isn't needed.", { site })}>
            <SecretInput aria-label={label(account.field)} autoFocus value={secret} onChange={setSecret} placeholder={t("Paste the value of auth")} />
          </Field>
          {account.steps.length > 0 && (
            <details open className="rounded-md border border-border bg-panel px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">{t("How to find it")}</summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
                {account.steps.map((step) => (
                  <li key={step}>{label(step)}</li>
                ))}
              </ol>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={signIn.isPending} disabled={!secret.trim()}>{t("Check and save")}</Button>
            <Button onClick={() => (setOpen(false), setSecret(""))}>{t("Cancel")}</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {account.state === "ok" && <Button size="sm" onClick={check}>{t("Check now")}</Button>}
          <Button size="sm" variant={account.state === "ok" ? "secondary" : "primary"} onClick={() => setOpen(true)}>
            {account.state === "ok" ? t("Replace…") : account.state === "expired" ? t("Sign in again…") : t("Sign in…")}
          </Button>
          {account.state !== "none" && <Button size="sm" onClick={signOut}>{t("Sign out")}</Button>}
        </div>
      )}
    </section>
  );
}
