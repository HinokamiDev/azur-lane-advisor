import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiFleetCandidates,
  ApiFleetDetail,
  ApiFleetShip,
  ApiFleetSlot,
  ApiFleetSummary,
} from "../../../src/web-api/schemas.ts";
import { ApiError } from "../lib/api.ts";
import {
  assignShip,
  createFleet,
  deleteFleet,
  fetchCandidates,
  fetchFleet,
  fetchFleets,
  removeShip,
  renameFleet,
} from "../lib/fleet-api.ts";
import {
  filledLabel,
  needsAttention,
  positionGroups,
  selectionAfterDelete,
  shortPositionLabel,
  statusLabel,
  unresolvedLines,
  validateFleetNameInput,
  type AliasLookup,
} from "../lib/fleet-ui.ts";
import { FallbackImage } from "./FallbackImage.tsx";
import { PortraitPlaceholder } from "./ShipCard.tsx";
import { FleetShipPicker, shipSubtitle } from "./FleetShipPicker.tsx";

type ListState =
  | { status: "loading" }
  | { status: "ready"; fleets: ApiFleetSummary[] }
  | { status: "error"; message: string };

type DetailState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; fleet: ApiFleetDetail }
  | { status: "error"; message: string };

type Picker =
  | { status: "closed" }
  | { status: "loading"; positionId: string }
  | { status: "ready"; positionId: string; candidates: ApiFleetCandidates }
  | { status: "error"; positionId: string; message: string };

/**
 * Saved manual fleets.
 *
 * A pure consumer of the fleet API: every rule — who may stand where, what
 * counts as complete, why a placement was refused — is decided server-side and
 * rendered here as-is. This component re-derives none of it.
 */
export function FleetsView({ aliases }: { aliases: AliasLookup }): React.JSX.Element {
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailState>({ status: "idle" });
  const [picker, setPicker] = useState<Picker>({ status: "closed" });

  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  /** One in-flight write at a time, so a double click cannot submit twice. */
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const slotRefs = useRef(new Map<string, HTMLButtonElement>());

  const message = (err: unknown, fallback: string): string =>
    err instanceof ApiError ? err.message : fallback;

  const loadList = useCallback(async (): Promise<ApiFleetSummary[]> => {
    const { fleets } = await fetchFleets();
    setList({ status: "ready", fleets });
    return fleets;
  }, []);

  const loadDetail = useCallback(async (fleetId: string) => {
    setDetail({ status: "loading" });
    try {
      const { fleet } = await fetchFleet(fleetId);
      setDetail({ status: "ready", fleet });
    } catch (err) {
      setDetail({ status: "error", message: message(err, "Could not load this fleet.") });
    }
  }, []);

  // First load. A fleet API failure stays inside this view.
  useEffect(() => {
    let cancelled = false;
    loadList()
      .then((fleets) => {
        if (cancelled) return;
        if (fleets.length > 0) setSelectedId((current) => current ?? fleets[0]!.fleetId);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setList({ status: "error", message: message(err, "Could not load your fleets.") });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loadList]);

  // Whenever the selection changes, load that fleet and reset the transient UI.
  useEffect(() => {
    setPicker({ status: "closed" });
    setRenaming(false);
    setConfirmingDelete(false);
    setError(null);
    if (selectedId === null) {
      setDetail({ status: "idle" });
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  /** After any write: refresh BOTH the open fleet and the list summary. */
  const refresh = async (fleetId: string, fleet: ApiFleetDetail): Promise<void> => {
    setDetail({ status: "ready", fleet });
    try {
      await loadList();
    } catch {
      // The editor is already correct; a stale summary is not worth an error.
    }
    void fleetId;
  };

  const onCreate = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      // No name: the server assigns the first free `Fleet N`.
      const { fleet } = await createFleet({});
      await loadList();
      setSelectedId(fleet.fleetId); // newly created fleets are selected automatically
    } catch (err) {
      setError(message(err, "Could not create a fleet."));
    } finally {
      setSaving(false);
    }
  };

  const onRename = async (): Promise<void> => {
    if (saving || selectedId === null) return;
    const checked = validateFleetNameInput(nameDraft);
    if (!checked.ok) {
      setError(checked.message); // the editor stays open on failure
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { fleet } = await renameFleet(selectedId, { name: checked.name });
      await refresh(selectedId, fleet);
      setRenaming(false);
    } catch (err) {
      // The server is the authority: show ITS validation error, keep the form open.
      setError(message(err, "Could not rename this fleet."));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (): Promise<void> => {
    if (saving || selectedId === null || list.status !== "ready") return;
    setSaving(true);
    setError(null);
    try {
      const next = selectionAfterDelete(
        list.fleets.map((f) => f.fleetId),
        selectedId,
      );
      const { fleets } = await deleteFleet(selectedId);
      setList({ status: "ready", fleets });
      setConfirmingDelete(false);
      setSelectedId(next); // null returns to the empty state
    } catch (err) {
      setError(message(err, "Could not delete this fleet."));
    } finally {
      setSaving(false);
    }
  };

  const openPicker = async (positionId: string): Promise<void> => {
    if (selectedId === null) return;
    setError(null);
    setPicker({ status: "loading", positionId });
    try {
      const candidates = await fetchCandidates(selectedId, positionId);
      setPicker({ status: "ready", positionId, candidates });
    } catch (err) {
      setPicker({
        status: "error",
        positionId,
        message: message(err, "Could not load compatible ships."),
      });
    }
  };

  const closePicker = (positionId: string): void => {
    setPicker({ status: "closed" });
    slotRefs.current.get(positionId)?.focus();
  };

  const onAssign = async (positionId: string, shipId: string): Promise<void> => {
    if (saving || selectedId === null) return;
    setSaving(true);
    setError(null);
    try {
      const { fleet } = await assignShip(selectedId, positionId, { shipId });
      await refresh(selectedId, fleet);
      setPicker({ status: "closed" });
    } catch (err) {
      // A domain rejection is shown WITHOUT closing the picker.
      setError(message(err, "Could not assign that ship. Nothing was changed."));
    } finally {
      setSaving(false);
    }
  };

  const onRemove = async (positionId: string): Promise<void> => {
    if (saving || selectedId === null) return;
    setSaving(true);
    setError(null);
    try {
      const { fleet } = await removeShip(selectedId, positionId);
      await refresh(selectedId, fleet);
    } catch (err) {
      setError(message(err, "Could not remove that ship. Nothing was changed."));
    } finally {
      setSaving(false);
    }
  };

  const fleets = list.status === "ready" ? list.fleets : [];
  const groups = useMemo(
    () => (detail.status === "ready" ? positionGroups(detail.fleet.slots) : []),
    [detail],
  );

  if (list.status === "loading") {
    return (
      <div className="state" role="status">
        <div className="state__spinner" aria-hidden="true" />
        <p className="state__title">Loading your fleets…</p>
      </div>
    );
  }

  if (list.status === "error") {
    return (
      <div className="state state--error" role="alert">
        <p className="state__title">{list.message}</p>
        <p className="state__body">
          Saved fleets live in your local account file. The Ships and Equipment tabs still work.
        </p>
      </div>
    );
  }

  return (
    <div className="fleets">
      <aside className="fleets__list" aria-label="Saved fleets">
        <div className="fleets__list-head">
          <h2 className="fleets__list-title">Saved fleets</h2>
          <button
            type="button"
            className="button button--sm button--primary"
            disabled={saving}
            onClick={() => void onCreate()}
          >
            Create fleet
          </button>
        </div>

        {fleets.length === 0 ? (
          <p className="dock__hint">No saved fleets yet.</p>
        ) : (
          <ul className="fleets__items">
            {fleets.map((f) => (
              <li key={f.fleetId}>
                <button
                  type="button"
                  className="fleetitem"
                  aria-current={f.fleetId === selectedId ? "true" : undefined}
                  onClick={() => setSelectedId(f.fleetId)}
                >
                  <span className="fleetitem__name">{f.name}</span>
                  <span className="fleetitem__meta">
                    <span className={`fstatus fstatus--${f.status.status}`}>
                      {statusLabel(f.status.status)}
                    </span>
                    <span className="fleetitem__count">{filledLabel(f.status)}</span>
                    {f.status.flagshipPresent ? (
                      <span className="fleetitem__flag" title="Flagship assigned">
                        ★ Flagship
                      </span>
                    ) : (
                      <span className="fleetitem__flag fleetitem__flag--none">No flagship</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="fleets__editor" aria-label="Fleet editor">
        {fleets.length === 0 ? (
          <div className="state" role="status">
            <p className="state__title">You have no saved fleets.</p>
            <p className="state__body">
              A fleet is a template: six surface positions filled from your Dock. It may stay
              incomplete.
            </p>
            <button
              type="button"
              className="button button--primary"
              disabled={saving}
              onClick={() => void onCreate()}
            >
              Create your first fleet
            </button>
          </div>
        ) : null}

        {detail.status === "loading" ? <p className="dock__hint">Loading fleet…</p> : null}

        {detail.status === "error" ? (
          <p className="notice notice--warn" role="alert">
            {detail.message}
          </p>
        ) : null}

        {detail.status === "ready" ? (
          <>
            <div className="fleethead">
              {renaming ? (
                <form
                  className="fleethead__rename"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void onRename();
                  }}
                >
                  <label className="sr-only" htmlFor="fleet-name">
                    Fleet name
                  </label>
                  <input
                    id="fleet-name"
                    className="input"
                    value={nameDraft}
                    autoFocus
                    maxLength={80}
                    onChange={(e) => setNameDraft(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="button button--sm button--primary"
                    disabled={saving}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="button button--sm"
                    disabled={saving}
                    onClick={() => {
                      setRenaming(false);
                      setError(null);
                    }}
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <>
                  <h2 className="fleethead__name">{detail.fleet.name}</h2>
                  <span className={`fstatus fstatus--${detail.fleet.status.status}`}>
                    {statusLabel(detail.fleet.status.status)}
                  </span>
                  <span className="fleethead__count">
                    {filledLabel(detail.fleet.status)} positions
                  </span>
                  <span className="fleethead__actions">
                    <button
                      type="button"
                      className="button button--sm"
                      disabled={saving}
                      onClick={() => {
                        setNameDraft(detail.fleet.name);
                        setRenaming(true);
                        setConfirmingDelete(false);
                        setError(null);
                      }}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="button button--sm"
                      disabled={saving}
                      onClick={() => {
                        setConfirmingDelete(true);
                        setRenaming(false);
                        setError(null);
                      }}
                    >
                      Delete
                    </button>
                  </span>
                </>
              )}
            </div>

            {/* Deleting a fleet is explicit — never a single stray click. */}
            {confirmingDelete ? (
              <div className="notice notice--warn" role="alert">
                <p>
                  Delete <strong>{detail.fleet.name}</strong>? This removes only the fleet. Your
                  Dock, equipment and loadouts are untouched.
                </p>
                <span className="notice__actions">
                  <button
                    type="button"
                    className="button button--sm button--danger"
                    disabled={saving}
                    onClick={() => void onDelete()}
                  >
                    Delete fleet
                  </button>
                  <button
                    type="button"
                    className="button button--sm"
                    disabled={saving}
                    onClick={() => setConfirmingDelete(false)}
                  >
                    Keep it
                  </button>
                </span>
              </div>
            ) : null}

            {error !== null ? (
              <p className="notice notice--warn" role="alert">
                {error}
              </p>
            ) : null}

            {/* Stored members that no longer resolve. Shown, never hidden or repaired. */}
            {needsAttention(detail.fleet) ? (
              <div className="notice notice--warn" role="alert">
                <p>
                  <strong>Needs attention.</strong> {detail.fleet.unresolved.length} stored member(s)
                  no longer resolve. They are kept, not deleted.
                </p>
                <ul className="notice__list">
                  {unresolvedLines(detail.fleet.unresolved).map((u) => (
                    <li key={`${u.positionId}:${u.shipId}`}>
                      <code>{u.positionId}</code> · ship <code>{u.shipId}</code> — {u.reasons}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {groups.map((group) => (
              <section className="fgroup" key={group.side}>
                <h3 className="fgroup__title">{group.title}</h3>
                <ul className="fgroup__slots">
                  {group.slots.map((slot) => (
                    <SlotRow
                      key={slot.position.positionId}
                      slot={slot}
                      saving={saving}
                      picker={picker}
                      aliases={aliases}
                      buttonRef={(el) => {
                        if (el) slotRefs.current.set(slot.position.positionId, el);
                        else slotRefs.current.delete(slot.position.positionId);
                      }}
                      onOpenPicker={() => void openPicker(slot.position.positionId)}
                      onClosePicker={() => closePicker(slot.position.positionId)}
                      onAssign={(shipId) => void onAssign(slot.position.positionId, shipId)}
                      onRemove={() => void onRemove(slot.position.positionId)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : null}
      </section>
    </div>
  );
}

function SlotRow({
  slot,
  saving,
  picker,
  aliases,
  buttonRef,
  onOpenPicker,
  onClosePicker,
  onAssign,
  onRemove,
}: {
  slot: ApiFleetSlot;
  saving: boolean;
  picker: Picker;
  aliases: AliasLookup;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onOpenPicker: () => void;
  onClosePicker: () => void;
  onAssign: (shipId: string) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const { position, ship } = slot;
  const open = picker.status !== "closed" && picker.positionId === position.positionId;
  const label = shortPositionLabel(position.label);

  return (
    <li className="fslot" data-flagship={position.isFlagship ? "true" : undefined}>
      <div className="fslot__head">
        <span className="fslot__label">
          {position.isFlagship ? <span className="fslot__star">★</span> : null}
          {label}
        </span>
        {position.isFlagship ? <span className="fslot__tag">Flagship</span> : null}
      </div>

      <div className="fslot__body">
        {ship === null ? (
          <span className="fslot__empty">Empty</span>
        ) : (
          <>
            <span className="fslot__portrait">
              <FallbackImage
                candidates={ship.portraits}
                alt=""
                className="fslot__portrait-img"
                fallback={<PortraitPlaceholder name={ship.name ?? ship.shipId} />}
              />
            </span>
            <span className="fslot__ship">
              <span className="fslot__name">
                {/* An unresolved ship keeps its identity rather than vanishing. */}
                {ship.name ?? `UNRESOLVED [${ship.shipId}]`}
              </span>
              <span className="fslot__sub">{shipSubtitle(ship)}</span>
              {!ship.inDock ? (
                <span className="fslot__warn">No longer in your Dock</span>
              ) : null}
            </span>
          </>
        )}
      </div>

      <div className="fslot__actions">
        {ship === null ? (
          <button
            ref={buttonRef}
            type="button"
            className="button button--sm button--primary"
            disabled={saving}
            aria-expanded={open}
            aria-label={`Assign a ship to ${position.label}`}
            onClick={onOpenPicker}
          >
            Assign
          </button>
        ) : (
          <button
            ref={buttonRef}
            type="button"
            className="button button--sm"
            disabled={saving}
            aria-label={`Remove ${ship.name ?? ship.shipId} from ${position.label}`}
            onClick={onRemove}
          >
            {saving ? "…" : "Remove"}
          </button>
        )}
      </div>

      {open ? (
        <div className="fslot__picker">
          {picker.status === "loading" ? <p className="dock__hint">Loading…</p> : null}

          {picker.status === "error" ? (
            <p className="notice notice--warn" role="alert">
              {picker.message}
            </p>
          ) : null}

          {picker.status === "ready" ? (
            <FleetShipPicker
              candidates={picker.candidates}
              saving={saving}
              aliases={aliases}
              onPick={onAssign}
              onCancel={onClosePicker}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Kept for the editor's own typing. */
export type { ApiFleetShip };
