import { useCallback, useEffect, useRef, useState } from "react";

export function ProofingInstall({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState({ busy: false, message: "", mb: 0 });
  const request = useCallback(async (action: string) => {
    try {
      const response = await fetch(`/api/proofing/install?action=${action}`, { method: "POST" });
      if (!response.ok) throw new Error("Could not check the installation.");
      setStatus(await response.json());
    } catch (error) { setStatus({ busy: false, message: String(error), mb: 0 }); }
  }, []);
  useEffect(() => {
    dialog.current?.showModal();
    void request("status");
  }, [request]);
  useEffect(() => {
    if (!status.busy) return;
    const timer = window.setInterval(() => void request("status"), 750);
    return () => window.clearInterval(timer);
  }, [request, status.busy]);
  return <dialog ref={dialog} className="small-dialog" aria-label="Multilingual proofreading" onClose={onClose}>
    <header className="dialog-header">
      <h2>Multilingual proofreading</h2>
      <button type="button" onClick={() => dialog.current?.close()}>Close</button>
    </header>
    <p>Download LanguageTool and its Java runtime for offline spelling and grammar checks in about 30 languages.
      English checks with Harper are already included.</p>
    <p role="status">{status.message}</p>
    {status.busy ? <button type="button" onClick={() => void request("cancel")}>Cancel download</button>
      : <button type="button" onClick={() => void request("start")}>Install or repair {status.mb ? `(${status.mb} MB)` : ""}</button>}
  </dialog>;
}
