import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ApiCandidateCopy,
  ApiLoadoutSlot,
  ApiShipLoadout,
} from "../../../src/web-api/schemas.ts";
import { ApiError } from "../lib/api.ts";
import {
  assignEquipment,
  fetchShipLoadout,
  fetchSlotCandidates,
  unassignSlot,
} from "../lib/equipment-api.ts";
import { FallbackImage } from "./FallbackImage.tsx";
import { EquipmentPlaceholder } from "./EquipmentCard.tsx";

type Load =
  | { status: "loading" }
  | { status: "ready"; loadout: ApiShipLoadout }
  | { status: "error"; message: string };

type Picker =
  | { status: "closed" }
  | { status: "loading"; slotId: string }
  | { status: "ready"; slotId: string; compatible: ApiCandidateCopy[]; excluded: number }
  | { status: "error"; slotId: string; message: string };

/**
 * The ship's real equipment slots, and what is in them.
 *
 * Slots come from master data (5 per ship, indexed 1..5); labels are derived
 * from the canonical equipment-type codes the slot accepts — never invented.
 */
export function LoadoutSection({
  shipId,
  inDock,
  onLoadoutChanged,
}: {
  shipId: string;
  inDock: boolean;
  onLoadoutChanged: () => void;
}): React.JSX.Element {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [picker, setPicker] = useState<Picker>({ status: "closed" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Focus returns to the slot button that opened the picker. */
  const slotRefs = useRef(new Map<string, HTMLButtonElement>());

  const reload = useCallback(async () => {
    try {
      const { loadout } = await fetchShipLoadout(shipId);
      setLoad({ status: "ready", loadout });
    } catch (err) {
      setLoad({
        status: "error",
        message: err instanceof ApiError ? err.message : "Could not load this ship's loadout.",
      });
    }
  }, [shipId]);

  useEffect(() => {
    setLoad({ status: "loading" });
    setPicker({ status: "closed" });
    setError(null);
    void reload();
  }, [reload]);

  const openPicker = async (slotId: string): Promise<void> => {
    setError(null);
    setPicker({ status: "loading", slotId });
    try {
      const c = await fetchSlotCandidates(shipId, slotId);
      setPicker({
        status: "ready",
        slotId,
        compatible: c.compatible,
        // Reasons exist in the API; the panel just shows how many were excluded.
        excluded: c.assignedElsewhere.length + c.incompatible.length,
      });
    } catch (err) {
      setPicker({
        status: "error",
        slotId,
        message: err instanceof ApiError ? err.message : "Could not load compatible equipment.",
      });
    }
  };

  const closePicker = (slotId: string): void => {
    setPicker({ status: "closed" });
    slotRefs.current.get(slotId)?.focus();
  };

  const assign = async (slotId: string, copyId: string): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const { loadout } = await assignEquipment(shipId, slotId, { copyId });
      setLoad({ status: "ready", loadout });
      closePicker(slotId);
      onLoadoutChanged();
    } catch (err) {
      // Domain rejection is shown WITHOUT closing the drawer.
      setError(err instanceof ApiError ? err.message : "Could not equip. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  };

  const unassign = async (slotId: string): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const { loadout } = await unassignSlot(shipId, slotId);
      setLoad({ status: "ready", loadout });
      onLoadoutChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not remove. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="detail__section">
      <div className="detail__section-head">
        <h3>Loadout</h3>
        {load.status === "ready" ? (
          <span className="pill">
            {load.loadout.slots.filter((s) => s.equipped !== null).length}/
            {load.loadout.slots.length} equipped
          </span>
        ) : null}
      </div>

      {load.status === "loading" ? <p className="dock__hint">Loading slots…</p> : null}

      {load.status === "error" ? (
        <p className="notice notice--warn" role="alert">
          {load.message}
        </p>
      ) : null}

      {!inDock && load.status === "ready" ? (
        <p className="dock__hint">
          Add this ship to your Dock before equipping it. Its real slots are shown below.
        </p>
      ) : null}

      {error !== null ? (
        <p className="notice notice--warn" role="alert">
          {error}
        </p>
      ) : null}

      {load.status === "ready" ? (
        <ul className="slots">
          {load.loadout.slots.map((entry) => (
            <SlotRow
              key={entry.slot.slotId}
              entry={entry}
              inDock={inDock}
              saving={saving}
              picker={picker}
              buttonRef={(el) => {
                if (el) slotRefs.current.set(entry.slot.slotId, el);
                else slotRefs.current.delete(entry.slot.slotId);
              }}
              onOpenPicker={() => void openPicker(entry.slot.slotId)}
              onClosePicker={() => closePicker(entry.slot.slotId)}
              onAssign={(copyId) => void assign(entry.slot.slotId, copyId)}
              onUnassign={() => void unassign(entry.slot.slotId)}
            />
          ))}
        </ul>
      ) : null}

      {load.status === "ready" && load.loadout.unresolved.length > 0 ? (
        <p className="notice notice--warn">
          {load.loadout.unresolved.length} stored assignment(s) no longer resolve (missing slot,
          copy, or equipment). They are kept, not deleted.
        </p>
      ) : null}
    </section>
  );
}

function SlotRow({
  entry,
  inDock,
  saving,
  picker,
  buttonRef,
  onOpenPicker,
  onClosePicker,
  onAssign,
  onUnassign,
}: {
  entry: ApiLoadoutSlot;
  inDock: boolean;
  saving: boolean;
  picker: Picker;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onOpenPicker: () => void;
  onClosePicker: () => void;
  onAssign: (copyId: string) => void;
  onUnassign: () => void;
}): React.JSX.Element {
  const { slot, equipped } = entry;
  const open = picker.status !== "closed" && picker.slotId === slot.slotId;

  return (
    <li className="slot" data-role={slot.role}>
      <div className="slot__head">
        <span className="slot__pos">{slot.position}</span>
        <span className="slot__meta">
          <span className="slot__label">{slot.label}</span>
          <span className="slot__eff">efficiency {Math.round(slot.efficiency * 100)}%</span>
        </span>
      </div>

      <div className="slot__body">
        {equipped === null ? (
          <span className="slot__empty">Empty</span>
        ) : (
          <>
            <span className="eqicon eqicon--sm">
              <FallbackImage
                candidates={equipped.icons}
                alt=""
                className="eqicon__img"
                fallback={<EquipmentPlaceholder name={equipped.name ?? equipped.equipmentId} />}
              />
            </span>
            <span className="slot__item">
              <span className="slot__name">
                {/* An unresolved item keeps its identity rather than vanishing. */}
                {equipped.name ?? `UNRESOLVED [${equipped.equipmentId}]`}
              </span>
              <span className="slot__sub">
                +{equipped.enhancement}
                {equipped.type !== null ? ` · ${equipped.type}` : ""}
              </span>
            </span>
          </>
        )}
      </div>

      <div className="slot__actions">
        {equipped === null ? (
          <button
            ref={buttonRef}
            type="button"
            className="button button--sm button--primary"
            disabled={saving || !inDock}
            aria-expanded={open}
            aria-label={`Assign equipment to slot ${slot.position}, ${slot.label}`}
            onClick={onOpenPicker}
          >
            Assign
          </button>
        ) : (
          <>
            <button
              ref={buttonRef}
              type="button"
              className="button button--sm"
              disabled={saving || !inDock}
              aria-label={`Remove equipment from slot ${slot.position}`}
              onClick={onUnassign}
            >
              {saving ? "…" : "Remove"}
            </button>
          </>
        )}
      </div>

      {open ? (
        <div className="picker" role="group" aria-label={`Compatible equipment for slot ${slot.position}`}>
          <div className="picker__head">
            <span className="picker__title">Your compatible {slot.label}</span>
            <button
              type="button"
              className="button button--sm"
              onClick={onClosePicker}
              aria-label="Close picker"
            >
              Cancel
            </button>
          </div>

          {picker.status === "loading" ? <p className="dock__hint">Loading…</p> : null}

          {picker.status === "error" ? (
            <p className="notice notice--warn" role="alert">
              {picker.message}
            </p>
          ) : null}

          {picker.status === "ready" && picker.compatible.length === 0 ? (
            <p className="dock__hint">
              You own no compatible, available equipment for this slot.
              {picker.excluded > 0
                ? ` ${picker.excluded} owned cop${picker.excluded === 1 ? "y is" : "ies are"} excluded (already equipped or incompatible).`
                : " Add some in the Equipment tab."}
            </p>
          ) : null}

          {picker.status === "ready" && picker.compatible.length > 0 ? (
            <>
              <ul className="picker__list">
                {picker.compatible.map((c) => (
                  <li key={c.copyId}>
                    <button
                      type="button"
                      className="pick"
                      disabled={saving}
                      onClick={() => onAssign(c.copyId)}
                    >
                      <span className="eqicon eqicon--sm">
                        <FallbackImage
                          candidates={c.icons}
                          alt=""
                          className="eqicon__img"
                          fallback={<EquipmentPlaceholder name={c.name ?? c.equipmentId} />}
                        />
                      </span>
                      <span className="pick__text">
                        <span className="pick__name">{c.name ?? c.equipmentId}</span>
                        <span className="pick__sub">
                          {c.rarity !== null ? `${c.rarity} · ` : ""}
                          {c.type ?? ""}
                        </span>
                        {/* The physical copy identity, in secondary text. */}
                        <span className="pick__copy">{c.copyId.slice(0, 8)}</span>
                      </span>
                      <span className="pick__enh">+{c.enhancement}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {picker.excluded > 0 ? (
                <p className="picker__note">
                  {picker.excluded} owned cop{picker.excluded === 1 ? "y" : "ies"} excluded (already
                  equipped elsewhere or incompatible).
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
