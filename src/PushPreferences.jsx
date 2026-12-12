import React, { useEffect, useState } from "react";

export default function PushPreferences({ request }) {
  const [device, setDevice] = useState(null);
  const [publicKey, setPublicKey] = useState("");
  const [message, setMessage] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState(false);
  const supported =
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;

  useEffect(() => {
    if (!supported) return;
    let active = true;
    Promise.all([navigator.serviceWorker.ready, request("push/config")])
      .then(async ([registration, config]) => {
        const subscription = await registration.pushManager.getSubscription();
        if (active) {
          setDevice(registration);
          setPublicKey(config.public_key);
          setEnabled(Boolean(subscription));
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
      if (!enabled && (await Notification.requestPermission()) !== "granted") {
        setMessage(
          "Allow notifications in your device settings to enable alerts.",
        );
        return;
      }
      let subscription = await device.pushManager.getSubscription();
      if (enabled && subscription) {
        await request("push/subscription", {
          endpoint: subscription.endpoint,
          remove: true,
        });
        await subscription.unsubscribe();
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
