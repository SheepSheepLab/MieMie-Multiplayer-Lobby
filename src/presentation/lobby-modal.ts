// A native modal makes everything outside itself inert, including top-layer popovers.
const stacks = new WeakMap<Document, HTMLDialogElement[]>();
export const lobbyModalChange = 'miemie:lobby-modal-change';

export function activeLobbyModal(doc: Document) {
  return stacks.get(doc)?.findLast(dialog => dialog.isConnected && dialog.open) ?? null;
}

export function showLobbyModal(dialog: HTMLDialogElement) {
  const doc = dialog.ownerDocument;
  dialog.showModal();
  const stack = stacks.get(doc) ?? [];
  stack.push(dialog);
  stacks.set(doc, stack);
  doc.dispatchEvent(new Event(lobbyModalChange));
}

export function closeLobbyModal(dialog: HTMLDialogElement) {
  const doc = dialog.ownerDocument;
  const stack = stacks.get(doc);
  const index = stack?.lastIndexOf(dialog) ?? -1;
  dialog.close();
  if (index === -1) return;
  stack!.splice(index, 1);
  doc.dispatchEvent(new Event(lobbyModalChange));
}
