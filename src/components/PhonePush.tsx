import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { removePushSubscription, savePushSubscription } from "@/lib/push.functions";

const VAPID_PUBLIC_KEY =
  "BO8Dck3dyZ4vKz_lyVpdZYC3AIv36eAxyNpdfOjFaVyyOK9EI9gpwrlLM3iHiqa4NfHlcIXSmw-4PlUA-h8FuFM";

const toKey = (s: string): Uint8Array<ArrayBuffer> => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

type Status = "checking" | "unsupported" | "blocked" | "off" | "on" | "busy";

export function PhonePush({ inst, thresholdM }: { inst: "SPY" | "SPX"; thresholdM: number }) {
  const [status, setStatus] = useState<Status>("checking");
  const save = useServerFn(savePushSubscription);
  const remove = useServerFn(removePushSubscription);

  const supported = () =>
    typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

  const payload = (sub: PushSubscription) => {
    const j = sub.toJSON();
    return { endpoint: sub.endpoint, p256dh: j.keys!.p256dh!, auth: j.keys!.auth!, inst, thresholdM };
  };

  useEffect(() => {
    (async () => {
      if (!supported()) return setStatus("unsupported");
      if (Notification.permission === "denied") return setStatus("blocked");
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      setStatus(sub ? "on" : "off");
    })().catch(() => setStatus("unsupported"));
  }, []);

  // Keep the server's instrument/threshold in sync with the on-screen setting.
  useEffect(() => {
    if (status !== "on") return;
    const t = setTimeout(async () => {
      const reg = await navigator.serviceWorker.getRegistration("/sw.js");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) await save({ data: payload(sub) }).catch(() => {});
    }, 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inst, thresholdM, status]);

  const enable = async () => {
    setStatus("busy");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") return setStatus(perm === "denied" ? "blocked" : "off");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(VAPID_PUBLIC_KEY) }));
      await save({ data: payload(sub) });
      setStatus("on");
      toast.success("Phone notifications enabled");
    } catch (e) {
      setStatus("off");
      toast.error("Could not enable phone notifications", {
        description: e instanceof Error ? e.message : "Open the published app directly in Chrome (not inside the editor).",
      });
    }
  };

  const disable = async () => {
    setStatus("busy");
    const reg = await navigator.serviceWorker.getRegistration("/sw.js");
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await remove({ data: { endpoint: sub.endpoint } }).catch(() => {});
      await sub.unsubscribe().catch(() => {});
    }
    setStatus("off");
  };

  const label: Record<Status, string> = {
    checking: "Checking…",
    unsupported: "Phone notifications not supported in this browser",
    blocked: "Notifications blocked in browser settings",
    off: "Phone notifications: not enabled",
    on: `Phone notifications: ON (${inst} ±$${thresholdM}M, works with app closed)`,
    busy: "Working…",
  };

  return (
    <div className="flex flex-col items-end gap-0.5">
      {(status === "off" || status === "on" || status === "busy") && (
        <button
          onClick={status === "on" ? disable : enable}
          disabled={status === "busy"}
          className="rounded border border-border px-2 py-0.5 text-[10px] font-semibold text-foreground hover:bg-secondary"
        >
          {status === "on" ? "Disable phone notifications" : "Enable phone notifications"}
        </button>
      )}
      <span className="text-[9px] text-muted-foreground">{label[status]}</span>
    </div>
  );
}
