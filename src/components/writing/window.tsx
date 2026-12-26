"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { WritingSession } from "./session";

const WindowContext = createContext<WritingSession | null>(null);

export function useWritingActions() {
  const session = useContext(WindowContext);
  if (!session) throw new Error("A writing surface needs a WritingWindow.");
  return session;
}

export function useWritingWindow() {
  const session = useWritingActions();
  useSyncExternalStore(session.subscribe, session.version, session.version);
  return session;
}

export function WritingWindow({ children }: { children: ReactNode }) {
  const [session] = useState(() => new WritingSession());
  useEffect(() => () => session.dispose(), [session]);
  return (
    <WindowContext value={session}>
      <div className="flex h-svh min-h-0 min-w-0 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    </WindowContext>
  );
}
