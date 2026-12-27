import { useEffect, useRef, useState, type RefObject } from "react";
import { API_BASE } from "./api";

/** Measure a container so SVG charts render at exact pixel sizes. */
export function useContainerWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(Math.floor(el.getBoundingClientRect().width));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Subscribe to the engine's SSE revision stream. Returns a counter that bumps
 * whenever workspace state changes, so polling effects can refresh immediately.
 * Falls back silently to polling if the stream is unavailable or drops.
 */
export function useLiveTick(token: string): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!token) return;
    let stop = false;
    let controller: AbortController | null = null;
    let retry: number | undefined;
    const connect = async () => {
      controller = new AbortController();
      try {
        const res = await fetch(`${API_BASE}/api/stream`, {
          headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!stop) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx: number;
          while ((idx = buffer.indexOf("\n\n")) >= 0) {
            const chunk = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const lines = chunk.split("\n");
            const eventLine = lines.find((l) => l.startsWith("event:")) ?? "";
            const dataLine = lines.find((l) => l.startsWith("data:")) ?? "";
            if (eventLine.includes("revision") && dataLine.slice(5).trim()) {
              setTick((t) => t + 1);
            }
          }
        }
      } catch (err) {
        if (stop || (err instanceof DOMException && err.name === "AbortError")) return;
      }
      if (!stop) retry = window.setTimeout(() => void connect(), 2500);
    };
    void connect();
    return () => {
      stop = true;
      controller?.abort();
      if (retry) window.clearTimeout(retry);
    };
  }, [token]);
  return tick;
}
