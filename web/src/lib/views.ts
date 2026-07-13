/**
 * The top-level views, in tab order.
 *
 * A plain table rather than a router: switching views is local state, so there
 * is no routing dependency and each catalog keeps its own search state.
 */
export const VIEWS = [
  { id: "ships", label: "Ships", context: "Ship Catalog" },
  { id: "equipment", label: "Equipment", context: "Equipment" },
  { id: "fleets", label: "Fleets", context: "Fleets" },
  { id: "advisor", label: "Advisor", context: "Advisor" },
] as const;

export type View = (typeof VIEWS)[number]["id"];

export function viewContext(view: View): string {
  return VIEWS.find((v) => v.id === view)!.context;
}

/**
 * Fleets brings its own search (inside the ship picker), and the Advisor has
 * nothing to search — it analyzes the fleets you already saved. Both hide the
 * header search.
 */
export function viewHasHeaderSearch(view: View): boolean {
  return view === "ships" || view === "equipment";
}
