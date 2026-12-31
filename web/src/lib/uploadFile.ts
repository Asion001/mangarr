import { basePath } from "../api/client";
import { t } from "./i18n/core";

/**
 * uploadFile sends a .zip with XMLHttpRequest, which (unlike fetch) reports
 * how much of the body has gone out. It returns what the server answers.
 */
export function uploadFile<T = unknown>(path: string, f: File, progress: (done: number, total: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", basePath + path);
    xhr.setRequestHeader("Content-Type", "application/zip");
    xhr.upload.onprogress = (e) => progress(e.loaded, e.lengthComputable ? e.total : f.size);
    xhr.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // not JSON
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as T);
      reject(new Error((body as { detail?: string } | undefined)?.detail || `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error(t("The upload was interrupted")));
    xhr.send(f);
  });
}
