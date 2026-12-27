import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { get } from "../lib/api";
import { dismissExpiry, expiryWarning, HTTPS_CHANGED, isDismissed } from "../lib/https";
import type { HttpsExpiry } from "../lib/types";
import { CertificateIcon } from "./HttpsGuide";

/** A dashboard can stay open for days. The server answers from what its daily check found. */
const ASK_AGAIN_MS = 15 * 60 * 1000;

/** NerdPoll's own certificate has 60 days or less left (#224). Dismissed, it stays away until the next daily check. */
export function ExpiryToast({ to }: { to: string }) {
  const [expiry, setExpiry] = useState<HttpsExpiry | null>(null);
  const [gone, setGone] = useState("");
  const ask = useCallback(() => {
    get<{ expiry: HttpsExpiry | null }>("/https/expiry").then(
      (answer) => setExpiry(answer.expiry),
      () => undefined,
    );
  }, []);
  useEffect(() => {
    ask();
    const timer = window.setInterval(ask, ASK_AGAIN_MS);
    window.addEventListener(HTTPS_CHANGED, ask);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(HTTPS_CHANGED, ask);
    };
  }, [ask]);
  const warning = expiry && gone !== expiry.checkedAt && !isDismissed(expiry) ? expiryWarning(expiry) : null;
  const dismiss = () => {
    if (!expiry) return;
    dismissExpiry(expiry);
    setGone(expiry.checkedAt);
  };
  return (
    // Always there: a screen reader reads what appears in it.
    <div className="toasts" role="status">
      {warning ? (
        <div className={`toast ${warning.expired ? "bad" : "warn"}`}>
          <span className="toast-icon">
            <CertificateIcon />
          </span>
          <div className="toast-body">
            <strong>{warning.title}</strong>
            <p className="small">{warning.text}</p>
            <div className="row">
              <Link className="btn btn-small btn-primary" to={to} onClick={() => document.getElementById("https")?.scrollIntoView({ block: "start" })}>
                {warning.action}
              </Link>
              <button type="button" className="btn btn-small" onClick={dismiss}>
                Dismiss
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
