import React, { useEffect, useState } from "react";

export default function PushPreferences({ request, onDismiss, onInstall }) {
  const [device, setDevice] = useState(null);
  const [publicKey, setPublicKey] = useState("");
  const [message, setMessage] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState(() => window.Notification?.permission);
  const [pending, setPending] = useState(false);
  const supported =
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;
  const prompt = Boolean(onDismiss);
  const appleMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = navigator.standalone === true || window.matchMedia?.("(display-mode: standalone)")?.matches;
  const needsInstall = appleMobile && !installed;

  useEffect(() => {
    if (!supported) return;
    let active = true;
    Promise.all([navigator.serviceWorker.ready, request("push/config")])
      .then(async ([registration, config]) => {
        const subscription = await registration.pushManager.getSubscription();
        const status = subscription && window.Notification.permission === "granted"
          ? await request("push/subscription", { endpoint: subscription.endpoint, check: true })
          : null;
        if (active) {
          setDevice(registration);
          setPublicKey(config.public_key);
          setEnabled(Boolean(status?.enabled));
        }
      })
      .catch((e) => {
        if (active) setMessage(e.message);
      });
    return () => {
      active = false;
    };
  }, [supported, request]);

  async function toggle() {
    setPending(true);
    setMessage("");
    try {
      if (!enabled) {
        const nextPermission = window.Notification.permission === "granted"
          ? "granted" : await window.Notification.requestPermission();
        setPermission(nextPermission);
        if (nextPermission !== "granted") {
          setMessage("Allow notifications in your device settings to enable alerts.");
          return;
        }
      }
      let subscription = await device.pushManager.getSubscription();
      if (enabled) {
        if (subscription) {
          await request("push/subscription", {
            endpoint: subscription.endpoint,
            remove: true,
          });
          await subscription.unsubscribe();
        }
        setEnabled(false);
      } else if (!enabled) {
        const key = Uint8Array.from(
          atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")),
          (char) => char.charCodeAt(0),
        );
        subscription ||= await device.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
        try {
          await request("push/subscription", {
            subscription: subscription.toJSON(),
          });
        } catch (e) {
          await subscription.unsubscribe().catch(() => {});
          throw e;
        }
        setEnabled(true);
      }
    } catch (e) {
      setMessage(e.message);
    } finally {
      setPending(false);
    }
  }

  if (prompt && (enabled || (!needsInstall && (!supported || !device || !publicKey)))) return null;
  if (prompt) return (
    <section className="panel push-opt-in" aria-labelledby="push-opt-in-title">
      <div>
        <h2 id="push-opt-in-title">Enable device notifications</h2>
        <p>{needsInstall
          ? "Add ARKS Campus to your Home Screen and open it from there to enable alerts."
          : "Get class and assessment alerts in your notification tray, even when ARKS Campus is closed. Previews can appear on your lock screen."}</p>
        {!needsInstall && (message || permission === "denied") && (
          <p role="status">{message || "Notifications are blocked on this device. Allow them in your browser or device settings."}</p>
        )}
      </div>
      <div className="row gap wrap">
        {needsInstall
          ? <button type="button" className="button" onClick={onInstall}>How to install</button>
          : permission !== "denied" && <button type="button" className="button" disabled={pending} onClick={toggle}>
            {pending ? "Enabling…" : "Enable device notifications"}
          </button>}
        <button type="button" className="button secondary" disabled={pending} onClick={onDismiss}>Not now</button>
      </div>
    </section>
  );
  if (!supported)
    return (
      <p className="help-note">
        Device alerts require Web Push. On iPhone or iPad, add ARKS Campus to
        the Home Screen, then open it and enable notifications.
      </p>
    );
  if (!device || (!publicKey && !enabled))
    return (
      <p className="help-note">
        {message || "Device alerts are unavailable at the moment."}
      </p>
    );
  return (
    <div className="panel">
      <p>Get campus alerts in your device’s notification tray, even when the campus is closed. Alert previews can appear on your lock screen.</p>
      <button
        className="button secondary"
        type="button"
        disabled={pending}
        onClick={toggle}
      >
        {enabled
          ? "Disable device notifications"
          : "Enable device notifications"}
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
