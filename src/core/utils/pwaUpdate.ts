type UpdateListener = (pending: boolean) => void;

let activeMatch = false;
let pendingUpdate = false;
let reloadDispatched = false;
const listeners = new Set<UpdateListener>();

function emit(): void {
  for (const listener of listeners) {
    listener(pendingUpdate);
  }
}

export function setActiveMatchForPwaUpdate(inMatch: boolean): void {
  activeMatch = inMatch;
}

export function isPwaUpdatePending(): boolean {
  return pendingUpdate;
}

export function subscribePwaUpdatePending(listener: UpdateListener): () => void {
  listeners.add(listener);
  listener(pendingUpdate);
  return () => {
    listeners.delete(listener);
  };
}

export function triggerSingleFireReload(): void {
  if (reloadDispatched || typeof window === 'undefined') {
    return;
  }
  reloadDispatched = true;
  window.location.reload();
}

export function notifySwUpdateReady(): void {
  if (reloadDispatched) return;
  if (!activeMatch) {
    triggerSingleFireReload();
    return;
  }
  if (!pendingUpdate) {
    pendingUpdate = true;
    emit();
  }
}

export function applyPendingPwaUpdate(): void {
  if (!pendingUpdate) return;
  triggerSingleFireReload();
}
