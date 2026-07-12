import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiEquipmentCopy, ApiEquipmentDetail } from "../../../src/web-api/schemas.ts";
import { ApiError } from "../lib/api.ts";
import {
  addEquipmentCopies,
  fetchEquipmentDetail,
  removeEquipmentCopy,
  updateEquipmentCopy,
} from "../lib/equipment-api.ts";
import { formatTimestamp } from "../lib/format.ts";
import { FallbackImage } from "./FallbackImage.tsx";
import { EquipmentPlaceholder } from "./EquipmentCard.tsx";

type Load =
  | { status: "loading" }
  | { status: "ready"; detail: ApiEquipmentDetail }
  | { status: "error"; message: string };

/** Parse an enhancement field. Returns null when it is not a usable value. */
function parseEnhancement(raw: string, max: number): { value: number | null; error: string | null } {
  const text = raw.trim();
  if (text === "") return { value: null, error: "Enter a value from 0." };
  if (!/^\d+$/.test(text)) return { value: null, error: "Must be a whole number." };
  const n = Number(text);
  if (n < 0) return { value: null, error: "Cannot be negative." };
  // The item's REAL master maximum — not an assumed +10/+13.
  if (n > max) return { value: null, error: `This item enhances to +${max} at most.` };
  return { value: n, error: null };
}

export function EquipmentDetailPanel({
  equipmentId,
  onClose,
  onInventoryChanged,
}: {
  equipmentId: string;
  onClose: () => void;
  onInventoryChanged: () => void;
}): React.JSX.Element {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add form
  const [addEnh, setAddEnh] = useState("0");
  const [addCount, setAddCount] = useState("1");

  // Per-copy edit / remove
  const [editingCopyId, setEditingCopyId] = useState<string | null>(null);
  const [editEnh, setEditEnh] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const closeRef = useRef<HTMLButtonElement>(null);

  const reload = useCallback(async () => {
    try {
      const { equipment } = await fetchEquipmentDetail(equipmentId);
      setLoad({ status: "ready", detail: equipment });
    } catch (err) {
      setLoad({
        status: "error",
        message:
          err instanceof ApiError ? err.message : "Could not load this equipment from the local API.",
      });
    }
  }, [equipmentId]);

  useEffect(() => {
    setLoad({ status: "loading" });
    setFormError(null);
    setNotice(null);
    setEditingCopyId(null);
    setConfirmRemoveId(null);
    setAddEnh("0");
    setAddCount("1");
    void reload();
  }, [reload]);

  useEffect(() => {
    closeRef.current?.focus();
  }, [equipmentId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  const detail = load.status === "ready" ? load.detail : null;

  /** Every write refreshes the panel and the card's owned count. */
  const afterWrite = (next: ApiEquipmentDetail, message: string): void => {
    setLoad({ status: "ready", detail: next });
    setNotice(message);
    setFormError(null);
    onInventoryChanged();
  };

  const submitAdd = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (detail === null || saving) return;

    const enh = parseEnhancement(addEnh, detail.maxEnhancement);
    if (enh.error !== null || enh.value === null) {
      setFormError(enh.error ?? "Enter an enhancement level.");
      return;
    }
    const count = Number(addCount.trim());
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      setFormError("Copies must be a whole number from 1 to 50.");
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      const { equipment } = await addEquipmentCopies(equipmentId, {
        enhancement: enh.value,
        count,
      });
      afterWrite(
        equipment,
        count === 1 ? `Added 1 copy at +${enh.value}.` : `Added ${count} copies at +${enh.value}.`,
      );
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not add. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  };

  const submitEdit = async (copy: ApiEquipmentCopy): Promise<void> => {
    if (detail === null || saving) return;

    const enh = parseEnhancement(editEnh, detail.maxEnhancement);
    if (enh.error !== null || enh.value === null) {
      setFormError(enh.error ?? "Enter an enhancement level.");
      return;
    }

    setSaving(true);
    setNotice(null);
    try {
      // ONE exact copy, by its stable id. Siblings are untouched.
      const { equipment } = await updateEquipmentCopy(copy.copyId, { enhancement: enh.value });
      setEditingCopyId(null);
      afterWrite(equipment, `Updated one copy to +${enh.value}.`);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not save. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  };

  const submitRemove = async (copy: ApiEquipmentCopy): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const { equipment } = await removeEquipmentCopy(copy.copyId);
      setConfirmRemoveId(null);
      afterWrite(equipment, `Removed one copy (was +${copy.enhancement}).`);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not remove. Nothing was changed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="drawer" role="presentation">
      <div className="drawer__scrim" onClick={onClose} aria-hidden="true" />

      <div
        className="drawer__panel"
        role="dialog"
        aria-modal="true"
        aria-label={detail ? `${detail.name} details` : "Equipment details"}
      >
        <div className="drawer__head">
          <h2 className="drawer__title">{detail?.name ?? "Equipment"}</h2>
          <button
            ref={closeRef}
            type="button"
            className="drawer__close"
            onClick={onClose}
            aria-label="Close details"
          >
            ×
          </button>
        </div>

        <div className="drawer__body">
          {load.status === "loading" ? (
            <div className="state" role="status">
              <div className="state__spinner" aria-hidden="true" />
              <p className="state__title">Loading…</p>
            </div>
          ) : null}

          {load.status === "error" ? (
            <div className="state state--error" role="alert">
              <p className="state__title">{load.message}</p>
              <p className="state__body">
                The public equipment catalog still works. Inventory is unavailable right now.
              </p>
            </div>
          ) : null}

          {detail !== null ? (
            <>
              <div className="eqhero">
                <span className="eqicon eqicon--lg">
                  <FallbackImage
                    candidates={detail.icons}
                    alt={`Icon for ${detail.name}`}
                    className="eqicon__img"
                    fallback={<EquipmentPlaceholder name={detail.name} />}
                  />
                </span>
                <dl className="detail__facts">
                  <div>
                    <dt>Rarity</dt>
                    <dd data-rarity={detail.rarityCode}>{detail.rarity}</dd>
                  </div>
                  <div>
                    <dt>Type</dt>
                    <dd>{detail.type}</dd>
                  </div>
                  <div>
                    <dt>Faction</dt>
                    <dd>{detail.faction}</dd>
                  </div>
                  <div>
                    <dt>Max enhancement</dt>
                    <dd>+{detail.maxEnhancement}</dd>
                  </div>
                  <div>
                    <dt>Canonical ID</dt>
                    <dd className="detail__id">{detail.id}</dd>
                  </div>
                </dl>
              </div>

              {notice !== null ? (
                <p className="notice notice--ok" role="status">
                  {notice}
                </p>
              ) : null}
              {formError !== null ? (
                <p className="notice notice--warn" role="alert">
                  {formError}
                </p>
              ) : null}

              {detail.stats.length > 0 ? (
                <section className="detail__section">
                  <h3>Stats</h3>
                  <ul className="eqstats">
                    {detail.stats.map((s) => (
                      <li key={s.stat}>
                        <span className="eqstats__label">{s.label}</span>
                        <span className="eqstats__value">
                          {s.base === s.max ? (
                            <strong>{s.max}</strong>
                          ) : (
                            <>
                              {s.base} <span aria-hidden="true">→</span>{" "}
                              <strong>{s.max}</strong>
                              <span className="eqstats__at"> at +{detail.maxEnhancement}</span>
                            </>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section className="detail__section">
                <h3>Equippable on</h3>
                {detail.equippableMain.length === 0 && detail.equippableSub.length === 0 ? (
                  <p className="dock__hint">
                    Master data lists no hull compatibility for this item.
                  </p>
                ) : (
                  <div className="compat">
                    {detail.equippableMain.length > 0 ? (
                      <div className="compat__row">
                        <span className="compat__label">Main slot</span>
                        <span className="compat__hulls">
                          {detail.equippableMain.map((h) => (
                            <span className="compat__hull" key={`m-${h}`}>
                              {h}
                            </span>
                          ))}
                        </span>
                      </div>
                    ) : null}
                    {detail.equippableSub.length > 0 ? (
                      <div className="compat__row">
                        <span className="compat__label">Sub slot</span>
                        <span className="compat__hulls">
                          {detail.equippableSub.map((h) => (
                            <span className="compat__hull" key={`s-${h}`}>
                              {h}
                            </span>
                          ))}
                        </span>
                      </div>
                    ) : null}
                  </div>
                )}
                <p className="field__hint">
                  Which hulls may carry this as a main armament and which as a secondary. A
                  slot also has to accept the item&rsquo;s type — equip a copy from a ship&rsquo;s
                  Loadout.
                </p>
              </section>

              <section className="detail__section">
                <div className="detail__section-head">
                  <h3>Your copies</h3>
                  <span className={detail.copies.length > 0 ? "pill pill--owned" : "pill"}>
                    {detail.copies.length === 0 ? "None" : `${detail.copies.length} owned`}
                  </span>
                </div>

                {detail.copies.length === 0 ? (
                  <p className="dock__hint">
                    You do not own a copy of this yet. Each copy you add is a separate physical
                    item with its own enhancement level.
                  </p>
                ) : (
                  <ul className="copies">
                    {detail.copies.map((copy) => (
                      <li className="copy" key={copy.copyId}>
                        {editingCopyId === copy.copyId ? (
                          <form
                            className="copy__edit"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void submitEdit(copy);
                            }}
                          >
                            <label className="sr-only" htmlFor={`enh-${copy.copyId}`}>
                              Enhancement level for this copy
                            </label>
                            <input
                              id={`enh-${copy.copyId}`}
                              className="field__input field__input--sm"
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={detail.maxEnhancement}
                              step={1}
                              value={editEnh}
                              disabled={saving}
                              autoFocus
                              onChange={(e) => setEditEnh(e.target.value)}
                            />
                            <button type="submit" className="button button--sm button--primary" disabled={saving}>
                              {saving ? "Saving…" : "Save"}
                            </button>
                            <button
                              type="button"
                              className="button button--sm"
                              disabled={saving}
                              onClick={() => setEditingCopyId(null)}
                            >
                              Cancel
                            </button>
                          </form>
                        ) : confirmRemoveId === copy.copyId ? (
                          <div className="copy__confirm">
                            <span className="copy__warn">Remove this +{copy.enhancement} copy?</span>
                            <button
                              type="button"
                              className="button button--sm button--danger"
                              disabled={saving}
                              onClick={() => void submitRemove(copy)}
                            >
                              {saving ? "Removing…" : "Remove"}
                            </button>
                            <button
                              type="button"
                              className="button button--sm"
                              disabled={saving}
                              onClick={() => setConfirmRemoveId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="copy__enh">+{copy.enhancement}</span>
                            <span className="copy__info">
                              <span className="copy__id" title={copy.copyId}>
                                {copy.copyId.slice(0, 8)}
                              </span>
                              {copy.assignment === null ? (
                                <span className="copy__when">Unassigned</span>
                              ) : (
                                <span className="copy__equipped">
                                  Equipped on{" "}
                                  {copy.assignment.shipName ??
                                    `UNRESOLVED [${copy.assignment.shipId}]`}
                                  {copy.assignment.slotPosition !== null
                                    ? ` · Slot ${copy.assignment.slotPosition}`
                                    : ""}
                                  {copy.assignment.slotLabel !== null
                                    ? ` / ${copy.assignment.slotLabel}`
                                    : ""}
                                </span>
                              )}
                            </span>
                            <span className="copy__actions">
                              {/* Editing enhancement stays available while equipped. */}
                              <button
                                type="button"
                                className="button button--sm"
                                disabled={saving}
                                onClick={() => {
                                  setEditingCopyId(copy.copyId);
                                  setEditEnh(String(copy.enhancement));
                                  setConfirmRemoveId(null);
                                  setFormError(null);
                                }}
                              >
                                Edit
                              </button>
                              {copy.assignment === null ? (
                                <button
                                  type="button"
                                  className="button button--sm"
                                  disabled={saving}
                                  onClick={() => {
                                    setConfirmRemoveId(copy.copyId);
                                    setEditingCopyId(null);
                                    setFormError(null);
                                  }}
                                >
                                  Remove
                                </button>
                              ) : (
                                // An equipped copy cannot be deleted — unequip it first.
                                <button
                                  type="button"
                                  className="button button--sm"
                                  disabled
                                  title="Unequip this copy from its ship before deleting it."
                                >
                                  Remove
                                </button>
                              )}
                            </span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="detail__section">
                <h3>Add copies</h3>
                <form className="form form--row" onSubmit={(e) => void submitAdd(e)} noValidate>
                  <div className="field">
                    <label className="field__label" htmlFor="add-enh">
                      Enhancement
                      <span className="field__max">0–{detail.maxEnhancement}</span>
                    </label>
                    <input
                      id="add-enh"
                      className="field__input"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={detail.maxEnhancement}
                      step={1}
                      value={addEnh}
                      disabled={saving}
                      onChange={(e) => setAddEnh(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label className="field__label" htmlFor="add-count">
                      Copies
                    </label>
                    <input
                      id="add-count"
                      className="field__input"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={50}
                      step={1}
                      value={addCount}
                      disabled={saving}
                      onChange={(e) => setAddCount(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="button button--primary" disabled={saving}>
                    {saving ? "Adding…" : "Add"}
                  </button>
                </form>
                <p className="field__hint">
                  Each copy is tracked separately, so you can hold the same gun at +10 and at +0.
                </p>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
