import { useEffect, useState, useSyncExternalStore } from "react";
import { isMobileHost } from "./platform";
import { safeInvoke } from "./player";

const key = (output: string) => "wave.audioSyncMs." + output;
function read(output: string) {
  const ms = Number(localStorage.getItem(key(output)));
  return Number.isFinite(ms) ? Math.max(0, Math.min(600, ms)) : 0;
}
function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener("wave-sync", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener("wave-sync", listener);
  };
}
export const useSavedDelay = (output: string) =>
  useSyncExternalStore(subscribe, () => read(output));
export function saveDelay(output: string, ms: number) {
  localStorage.setItem(key(output), String(ms));
  window.dispatchEvent(new Event("wave-sync"));
}

let activeMs = 0;
export function visualDelayMs() {
  return activeMs;
}

export function useOutputDelay(output: string) {
  const delay = useSavedDelay(output);
  const enabledProfile = delay > 0;
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!enabledProfile) return;
    let stopped = false;
    let timer: number | undefined;
    let generation = 0;
    const check = async () => {
      const request = ++generation;
      clearTimeout(timer);
      if (document.hidden) return;
      const mobile = await isMobileHost();
      const enabled =
        !mobile ||
        (await safeInvoke<boolean>("bluetooth_output").catch(() => false));
      if (stopped || generation !== request) return;
      setActive(enabled);
      if (mobile) timer = window.setTimeout(check, 3000);
    };
    void check();
    window.addEventListener("wave-output-change", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("wave-output-change", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [enabledProfile]);
  const ms = active ? delay : 0;
  useEffect(() => {
    activeMs = ms;
    return () => {
      activeMs = 0;
    };
  }, [ms]);
  return ms;
}
