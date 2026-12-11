"use client";
import { useStore, type Selection } from "./store";

/** Props that make a table row selectable by pointer and keyboard. */
export function useSelectRow(): (selection: Exclude<Selection, null>) => React.HTMLAttributes<HTMLTableRowElement> {
  const { selection: current, select, prefs, setPrefs } = useStore();
  return selection => {
    const pick = () => { select(selection); if (!prefs.inspectorOpen) setPrefs({ inspectorOpen: true }); };
    const selected = current !== null && current.kind === selection.kind &&
      (current.kind === "line" || selection.kind === "line" ? false : current.id === selection.id);
    return {
      tabIndex: 0, "aria-selected": selected, onClick: pick,
      onKeyDown: event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(); } },
    };
  };
}
