let note = "Watching the next 1m close.";

export function botNote(): string {
  return note;
}

export function setBotNote(text: string): void {
  note = text;
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("ridge-note", { detail: text }));
  }
}
