import { useEffect, useState } from "react";
import type {
  ApiAdvisorCandidate,
  ApiAdvisorFleet,
  ApiAdvisorPosition,
  ApiAdvisorWarning,
} from "../../../src/web-api/schemas.ts";
import { ApiError } from "../lib/api.ts";
import { fetchAdvisorFleets } from "../lib/advisor-api.ts";
import {
  candidateHeading,
  CONFIDENCE_LABEL,
  fleetSummaryLine,
  loadoutLabel,
  positionLabel,
  scoreRows,
} from "../lib/advisor-ui.ts";

/**
 * Advisor v0 — a read-only view.
 *
 * It shows a HEURISTIC analysis and never hides that: every recommendation
 * carries its score breakdown, its reasoning and its confidence, and the
 * assumptions the advisor made are printed once at the top of each fleet rather
 * than buried. Nothing here can change the account.
 */
type State =
  | { status: "loading" }
  | { status: "ready"; fleets: ApiAdvisorFleet[] }
  | { status: "error"; message: string };

function WarningList({ warnings }: { warnings: readonly ApiAdvisorWarning[] }): React.JSX.Element | null {
  if (warnings.length === 0) return null;
  return (
    <ul className="advisor__warnings">
      {warnings.map((w) => (
        <li key={`${w.code}-${w.message}`} className="advisor__warning">
          <span className="pill advisor__warncode">{w.code}</span> {w.message}
        </li>
      ))}
    </ul>
  );
}

function Candidate({
  candidate,
  isAlternative,
}: {
  candidate: ApiAdvisorCandidate;
  isAlternative: boolean;
}): React.JSX.Element {
  return (
    <article className="advisor__candidate">
      <header className="advisor__candhead">
        <h5 className="advisor__candname">{candidateHeading(candidate, isAlternative)}</h5>
        <span className="advisor__score" aria-label="Advisor v0 heuristic score">
          {candidate.totalScore}
        </span>
      </header>

      <p className="advisor__meta">
        {candidate.hullType.toUpperCase()} · {candidate.formationSide} ·{" "}
        {candidate.level === null ? "level not recorded" : `Lv ${candidate.level}`} ·{" "}
        {loadoutLabel(candidate)}
      </p>

      <p className={`advisor__confidence advisor__confidence--${candidate.confidence}`}>
        {CONFIDENCE_LABEL[candidate.confidence]}
      </p>

      <ul className="advisor__why">
        {candidate.explanation.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>

      <details className="advisor__breakdown">
        <summary>Score breakdown (Advisor v0 heuristic)</summary>
        <dl className="advisor__scores">
          {scoreRows(candidate.scoreBreakdown).map((row) => (
            <div key={row.label} className="advisor__scorerow">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      </details>

      <WarningList warnings={candidate.warnings} />
    </article>
  );
}

function Position({ position }: { position: ApiAdvisorPosition }): React.JSX.Element {
  return (
    <section className="advisor__position">
      <h4 className="advisor__poshead">
        {positionLabel(position)}
        <span className="pill">{position.side}</span>
      </h4>

      {position.assigned === null ? (
        <p className="advisor__empty">This position is empty and needs a ship.</p>
      ) : (
        <>
          <p className="advisor__assignedlabel">Currently assigned</p>
          <Candidate candidate={position.assigned} isAlternative={false} />
        </>
      )}

      <WarningList warnings={position.warnings} />

      {position.primaryCandidate !== null ? (
        <div className="advisor__candidates">
          <p className="advisor__candlabel">Recommended for this position</p>
          <Candidate candidate={position.primaryCandidate} isAlternative={false} />
        </div>
      ) : position.assigned === null ? (
        <p className="advisor__none">
          No compatible ship left in your Dock for this position — the others are
          already recommended elsewhere in this fleet.
        </p>
      ) : null}

      {position.alternativeCandidates.length > 0 ? (
        <div className="advisor__candidates">
          <p className="advisor__candlabel">
            {position.assigned === null
              ? "Other options"
              : "Higher-scoring than the ship currently here"}
          </p>
          {position.alternativeCandidates.map((c) => (
            <Candidate key={c.shipId} candidate={c} isAlternative={true} />
          ))}
        </div>
      ) : position.assigned !== null ? (
        <p className="advisor__none">
          No Dock ship scores higher than the ship already here.
        </p>
      ) : null}
    </section>
  );
}

function Fleet({ fleet }: { fleet: ApiAdvisorFleet }): React.JSX.Element {
  return (
    <section className="advisor__fleet">
      <header className="advisor__fleethead">
        <h3 className="advisor__fleetname">{fleet.name}</h3>
        <span className="pill">{fleet.status}</span>
      </header>
      <p className="advisor__summary">{fleetSummaryLine(fleet)}</p>

      <details className="advisor__assumptions">
        <summary>What Advisor v0 assumed</summary>
        <ul>
          {fleet.assumptions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      </details>

      <WarningList warnings={fleet.fleetWarnings} />

      {fleet.positionAnalyses.map((p) => (
        <Position key={p.positionId} position={p} />
      ))}
    </section>
  );
}

export function AdvisorView(): React.JSX.Element {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { fleets } = await fetchAdvisorFleets();
        if (!cancelled) setState({ status: "ready", fleets });
      } catch (err) {
        if (cancelled) return;
        setState({
          status: "error",
          message: err instanceof ApiError ? err.message : "Could not load the advisor.",
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading") {
    return (
      <div className="state" role="status">
        <div className="state__spinner" aria-hidden="true" />
        <p className="state__title">Analyzing your fleets…</p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="state state--error" role="alert">
        <p className="state__title">{state.message}</p>
      </div>
    );
  }

  if (state.fleets.length === 0) {
    return (
      <div className="state" role="status">
        <p className="state__title">No saved fleets yet.</p>
        <p className="state__body">
          Build a fleet on the Fleets tab and the advisor will analyze it here.
        </p>
      </div>
    );
  }

  return (
    <div className="advisor">
      <p className="advisor__preamble">
        Advisor v0 is an <strong>explainable heuristic</strong>, not an optimizer. It ranks the
        ships already in your Dock and always shows why. It never changes your account.{" "}
        <strong>Stats are taken from the max limit-break stage and are not adjusted for level</strong>{" "}
        — no local source states the growth formula, so it is not guessed. Your level is used as a
        separate readiness signal. Each empty position is recommended a <em>different</em> ship,
        picked greedily in position order.
      </p>
      {state.fleets.map((f) => (
        <Fleet key={f.fleetId} fleet={f} />
      ))}
    </div>
  );
}
