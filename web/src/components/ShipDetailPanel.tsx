import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiShipDetail } from "../../../src/web-api/schemas.ts";
import {
  ApiError,
  confirmUnchanged,
  fetchShipDetail,
  saveProgress,
} from "../lib/api.ts";
import {
  initialFormValues,
  isUnchanged,
  toProgressRequest,
  todayIsoDate,
  validateForm,
  type FormErrors,
  type FormValues,
} from "../lib/account-form.ts";
import { formatTimestamp } from "../lib/format.ts";
import { FallbackImage } from "./FallbackImage.tsx";
import { PortraitPlaceholder } from "./ShipCard.tsx";
import { LoadoutSection } from "./LoadoutSection.tsx";

type Load =
  | { status: "loading" }
  | { status: "ready"; detail: ApiShipDetail }
  | { status: "error"; message: string };

type Mode = "view" | "edit";

export function ShipDetailPanel({
  shipId,
  onClose,
  onDockChanged,
}: {
  shipId: string;
  onClose: () => void;
  onDockChanged: () => void;
}): React.JSX.Element {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [mode, setMode] = useState<Mode>("view");
  const [values, setValues] = useState<FormValues | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const today = todayIsoDate(new Date());

  const reload = useCallback(async () => {
    try {
      const detail = await fetchShipDetail(shipId);
      setLoad({ status: "ready", detail });
      return detail;
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : "Could not load this ship from the local account API.";
      setLoad({ status: "error", message });
      return null;
    }
  }, [shipId]);

  useEffect(() => {
    setMode("view");
    setNotice(null);
    setFormError(null);
    setErrors({});
    setLoad({ status: "loading" });
    void reload();
  }, [reload]);

  // Move focus into the panel when it opens.
  useEffect(() => {
    closeRef.current?.focus();
  }, [shipId]);

  // Escape closes; background scrolling is locked while open.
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

  const startEdit = (): void => {
    if (detail === null) return;
    setValues(initialFormValues(detail, today));
    setErrors({});
    setFormError(null);
    setNotice(null);
    setMode("edit");
  };

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (detail === null || values === null || saving) return;

    const found = validateForm(detail, values);
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The domain refuses to fabricate an update; say so before the round trip.
    if (isUnchanged(detail, values)) {
      setFormError(
        "Nothing changed, so no update was recorded. If you checked the game and the values are still correct, use “Confirm unchanged”.",
      );
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const result = await saveProgress(shipId, toProgressRequest(detail, values));
      setLoad({ status: "ready", detail: result.ship });
      if (result.outcome === "unchanged") {
        setFormError("Nothing changed, so no update was recorded. Use “Confirm unchanged” instead.");
      } else {
        setMode("view");
        setNotice(result.outcome === "added" ? "Added to your Dock." : "Saved.");
        onDockChanged();
      }
    } catch (err) {
      // Server/domain validation is authoritative — show exactly what it said.
      setFormError(err instanceof ApiError ? err.message : "Could not save. Your data is unchanged.");
    } finally {
      setSaving(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (detail === null || saving) return;
    setSaving(true);
    setFormError(null);
    try {
      const result = await confirmUnchanged(shipId, { observedAt: today });
      setLoad({ status: "ready", detail: result.ship });
      setNotice("Confirmed unchanged — values untouched.");
      onDockChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : "Could not confirm. Your data is unchanged.");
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
        aria-label={detail ? `${detail.name} details` : "Ship details"}
        ref={panelRef}
      >
        <div className="drawer__head">
          <h2 className="drawer__title">{detail?.name ?? "Ship"}</h2>
          <button ref={closeRef} type="button" className="drawer__close" onClick={onClose} aria-label="Close details">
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
                The public catalog still works. Personal Dock data is unavailable right now.
              </p>
            </div>
          ) : null}

          {detail !== null ? (
            <>
              <div className="detail__hero">
                <div className="detail__portrait portrait">
                  <FallbackImage
                    candidates={[...detail.thumbnails, ...detail.paintings]}
                    alt={`Portrait of ${detail.name}`}
                    className="portrait__img"
                    fallback={<PortraitPlaceholder name={detail.name} />}
                  />
                </div>
                <dl className="detail__facts">
                  <div>
                    <dt>Rarity</dt>
                    <dd data-rarity={detail.rarityCode}>{detail.rarity}</dd>
                  </div>
                  <div>
                    <dt>Hull</dt>
                    <dd>{detail.hull}</dd>
                  </div>
                  <div>
                    <dt>Faction</dt>
                    <dd>{detail.faction}</dd>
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

              <section className="detail__section">
                <div className="detail__section-head">
                  <h3>Personal Dock</h3>
                  <span className={detail.dock ? "pill pill--owned" : "pill"}>
                    {detail.dock ? "In Dock" : "Not in Dock"}
                  </span>
                </div>

                {mode === "view" ? (
                  <ViewState detail={detail} onEdit={startEdit} onConfirm={confirm} saving={saving} />
                ) : (
                  <EditForm
                    detail={detail}
                    values={values ?? initialFormValues(detail, today)}
                    errors={errors}
                    saving={saving}
                    onChange={setValues}
                    onCancel={() => {
                      setMode("view");
                      setFormError(null);
                    }}
                    onSubmit={submit}
                  />
                )}

                {formError !== null ? (
                  <p className="notice notice--warn" role="alert">
                    {formError}
                  </p>
                ) : null}
              </section>

              {/* Real equipment slots, from master data. */}
              <LoadoutSection
                shipId={shipId}
                inDock={detail.dock !== null}
                onLoadoutChanged={onDockChanged}
              />

              <SkillList detail={detail} />

              {detail.dock !== null ? <History detail={detail} /> : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ViewState({
  detail,
  onEdit,
  onConfirm,
  saving,
}: {
  detail: ApiShipDetail;
  onEdit: () => void;
  onConfirm: () => void;
  saving: boolean;
}): React.JSX.Element {
  if (detail.dock === null) {
    return (
      <div className="dock__empty">
        <p className="dock__hint">This ship is not in your Dock yet.</p>
        <button type="button" className="button button--primary" onClick={onEdit} disabled={saving}>
          Add to Dock
        </button>
      </div>
    );
  }

  return (
    <>
      <div className="dock__level">
        <span className="dock__level-value">{detail.dock.level ?? "—"}</span>
        <span className="dock__level-label">Ship level</span>
      </div>

      <dl className="detail__times">
        <div>
          <dt>Last observed</dt>
          <dd>{formatTimestamp(detail.dock.observedAt)}</dd>
        </div>
        <div>
          <dt>Last recorded</dt>
          <dd>{formatTimestamp(detail.dock.recordedAt)}</dd>
        </div>
        <div>
          <dt>Last confirmed</dt>
          <dd>{formatTimestamp(detail.dock.lastConfirmedAt)}</dd>
        </div>
      </dl>

      <div className="dock__actions">
        <button type="button" className="button button--primary" onClick={onEdit} disabled={saving}>
          Edit
        </button>
        <button type="button" className="button" onClick={onConfirm} disabled={saving}>
          {saving ? "Working…" : "Confirm unchanged"}
        </button>
      </div>
    </>
  );
}

function EditForm({
  detail,
  values,
  errors,
  saving,
  onChange,
  onCancel,
  onSubmit,
}: {
  detail: ApiShipDetail;
  values: FormValues;
  errors: FormErrors;
  saving: boolean;
  onChange: (v: FormValues) => void;
  onCancel: () => void;
  onSubmit: (e: React.FormEvent) => void;
}): React.JSX.Element {
  return (
    <form className="form" onSubmit={onSubmit} noValidate>
      <div className="field">
        <label className="field__label" htmlFor="ship-level">
          Ship level
        </label>
        <input
          id="ship-level"
          className="field__input"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          placeholder="—"
          value={values.level}
          disabled={saving}
          aria-invalid={errors["level"] !== undefined}
          aria-describedby={errors["level"] !== undefined ? "ship-level-error" : undefined}
          onChange={(e) => onChange({ ...values, level: e.target.value })}
        />
        {/* Master data defines no ship level cap, so none is enforced. */}
        {errors["level"] !== undefined ? (
          <p className="field__error" id="ship-level-error">
            {errors["level"]}
          </p>
        ) : null}
      </div>

      {detail.skills.length === 0 ? (
        <p className="dock__hint">Master data lists no skills for this ship.</p>
      ) : null}

      {detail.skills.map((skill) => {
        const id = `skill-${skill.id}`;
        const error = errors[skill.id];
        return (
          <div className="field" key={skill.id}>
            <label className="field__label" htmlFor={id}>
              {skill.name}
              <span className="field__max">max {skill.maxLevel}</span>
            </label>
            <input
              id={id}
              className="field__input"
              type="number"
              inputMode="numeric"
              min={1}
              max={skill.maxLevel}
              step={1}
              placeholder="—"
              value={values.skills[skill.id] ?? ""}
              disabled={saving}
              aria-invalid={error !== undefined}
              aria-describedby={error !== undefined ? `${id}-error` : undefined}
              onChange={(e) =>
                onChange({ ...values, skills: { ...values.skills, [skill.id]: e.target.value } })
              }
            />
            {error !== undefined ? (
              <p className="field__error" id={`${id}-error`}>
                {error}
              </p>
            ) : null}
          </div>
        );
      })}

      <div className="field">
        <label className="field__label" htmlFor="observed-at">
          Observed on
        </label>
        <input
          id="observed-at"
          className="field__input"
          type="date"
          value={values.observedAt}
          disabled={saving}
          onChange={(e) => onChange({ ...values, observedAt: e.target.value })}
        />
        <p className="field__hint">When you saw this in the game. Leave as today if you just checked.</p>
      </div>

      <div className="dock__actions">
        <button type="submit" className="button button--primary" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function SkillList({ detail }: { detail: ApiShipDetail }): React.JSX.Element {
  return (
    <section className="detail__section">
      <h3>Skills</h3>
      {detail.skills.length === 0 ? (
        <p className="dock__hint">Master data lists no skills for this ship.</p>
      ) : (
        <ul className="skills">
          {detail.skills.map((skill) => (
            <li className="skill" key={skill.id}>
              <span className="skill__icon">
                <FallbackImage
                  candidates={skill.icons}
                  alt=""
                  className="skill__img"
                  fallback={<span className="skill__placeholder" aria-hidden="true" />}
                />
              </span>
              <span className="skill__text">
                <span className="skill__name">{skill.name}</span>
                <span className="skill__levels">
                  {skill.savedLevel === null ? (
                    <span className="skill__unset">not recorded</span>
                  ) : (
                    <strong>{skill.savedLevel}</strong>
                  )}
                  <span className="skill__max"> / {skill.maxLevel}</span>
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function History({ detail }: { detail: ApiShipDetail }): React.JSX.Element | null {
  const history = detail.dock?.history ?? [];
  if (history.length === 0) return null;

  return (
    <section className="detail__section">
      <h3>Recent history</h3>
      <ul className="history">
        {history.map((h) => (
          <li className="history__row" key={h.entryId}>
            <span className={`history__kind history__kind--${h.kind}`}>
              {h.kind === "confirmed" ? "confirmed" : h.kind}
            </span>
            <span className="history__when">{formatTimestamp(h.recordedAt)}</span>
            <span className="history__what">
              {h.kind === "confirmed"
                ? "nothing changed"
                : h.changes.map((c) => `${c.label} ${c.from ?? "—"} → ${c.to ?? "—"}`).join(", ")}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
