#!/usr/bin/env python3
"""Fleet landing rate & assignment monitor (FLEET-LANDING-RATE-TELLS).

Monitors trailing 3h fleet PR landing rate (threshold: >= 30%) and trailing 1h
assignment count (threshold: >= 30). Notifies the owner once on breach with the
measured numbers and single biggest reason, and clears automatically on recovery.
"""
from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from typing import Any, Callable

LANDING_WINDOW_SEC = 3 * 3600
ASSIGNMENT_WINDOW_SEC = 1 * 3600
LANDING_RATE_THRESHOLD_PCT = 30.0
ASSIGNMENTS_THRESHOLD = 30
MIN_PR_SAMPLE = 5

LANDED_STATUSES = frozenset({"landed", "merged"})


def _parse_iso(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _extract_reason(row: dict[str, Any]) -> str | None:
    for key in ("refused", "wait", "brainWait"):
        nested = row.get(key)
        if isinstance(nested, dict):
            why = nested.get("why")
            if isinstance(why, str) and why.strip():
                return why.strip()
    for key in ("reason", "why", "notLight"):
        val = row.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    status = row.get("status")
    if isinstance(status, str) and status.strip() and status.strip() not in LANDED_STATUSES:
        return f"status:{status.strip()}"
    return None


def _default_notify(body: str, eln_bin: str | None = None) -> bool:
    bin_path = eln_bin or os.environ.get("ELANOUS_BIN") or shutil.which("eln") or str(
        Path.home() / ".local/share/elanous/bin/eln"
    )
    try:
        proc = subprocess.run(
            [bin_path, "msg", "post", "--from", "FLEET-ROAD", "--to", "OP", "--kind", "alert", "--body", body],
            capture_output=True,
            text=True,
            timeout=12,
        )
        return proc.returncode == 0
    except Exception:
        return False


def _write_json_atomic(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _read_train_events(train_path: Path) -> tuple[set[int], dict[int, str]]:
    landed_prs: set[int] = set()
    train_reasons: dict[int, str] = {}
    if not train_path.exists():
        return landed_prs, train_reasons
    try:
        text = train_path.read_text(encoding="utf-8")
    except OSError:
        return landed_prs, train_reasons
    for line in text.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(row, dict):
            continue
        pr = row.get("pr")
        if not isinstance(pr, int) or pr <= 0:
            continue
        event = row.get("event")
        if event == "train.landed":
            landed_prs.add(pr)
        elif event in ("train.parked", "train.park-renew", "train.refused"):
            why = row.get("why") or row.get("reason")
            if isinstance(why, str) and why.strip():
                train_reasons[pr] = why.strip()
    return landed_prs, train_reasons


def check_fleet_road(
    state_root: Path,
    now: datetime | None = None,
    notify: Callable[[str], bool] | None = None,
) -> dict[str, Any]:
    now_dt = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    now_iso = now_dt.isoformat()
    ledger_path = state_root / "loop-agents" / "fleet-conductor" / "ledger.json"
    train_path = state_root / "land-graph" / "train.jsonl"
    state_path = state_root / "ops" / "fleet-road-state.json"
    lock_path = state_root / "ops" / "fleet-road-state.json.lock"

    # Read ledger fail-closed: unreadable/missing/corrupt ledger must NEVER become 0.
    try:
        raw = ledger_path.read_text(encoding="utf-8")
        ledger = json.loads(raw)
        if not isinstance(ledger, dict):
            raise ValueError("ledger root is not a JSON object")
        goals = ledger.get("goals", {})
        batches = ledger.get("batches", {})
        if not isinstance(goals, dict) or not isinstance(batches, dict):
            raise ValueError("ledger goals/batches must be JSON objects")
    except Exception as exc:
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with lock_path.open("a+", encoding="utf-8") as lock_fh:
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
            prior: dict[str, Any] = {}
            if state_path.exists():
                try:
                    loaded = json.loads(state_path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        prior = loaded
                except Exception:
                    prior = {}
            result = {
                "at": now_iso,
                "status": "unreadable",
                "landingRateStatus": "unreadable",
                "assignmentsStatus": "unreadable",
                "landingRatePct": None,
                "landedPrs": None,
                "totalPrs": None,
                "assignments1h": None,
                "topReason": None,
                "active": bool(prior.get("active", False)),
                "notified": False,
                "cleared": False,
                "error": f"unreadable ledger: {type(exc).__name__}: {exc}",
            }
            next_state = dict(prior)
            next_state.update({
                "lastAt": now_iso,
                "lastStatus": "unreadable",
                "lastError": result["error"],
            })
            _write_json_atomic(state_path, next_state)
        return result

    landing_cutoff = now_dt - timedelta(seconds=LANDING_WINDOW_SEC)
    assign_cutoff = now_dt - timedelta(seconds=ASSIGNMENT_WINDOW_SEC)
    train_landed, train_reasons = _read_train_events(train_path)

    # 1. Measure 3h fleet PRs and 1h assignments
    prs: dict[int, dict[str, Any]] = {}
    assignments_1h = 0
    assigned_goal_ids: set[str] = set()
    reason_counts: Counter[str] = Counter()

    for goal_id, row in goals.items():
        if not isinstance(row, dict):
            continue
        at_dt = _parse_iso(row.get("at"))
        if at_dt is not None and assign_cutoff < at_dt <= now_dt:
            assignments_1h += 1
            assigned_goal_ids.add(str(goal_id))
            if row.get("status") not in LANDED_STATUSES and row.get("status") != "done":
                r = _extract_reason(row)
                if r:
                    reason_counts[r] += 1

        pr_num = row.get("pr")
        pr_dt = _parse_iso(row.get("prAt") or row.get("at") or row.get("progressAt"))
        if isinstance(pr_num, int) and pr_num > 0 and pr_dt is not None and landing_cutoff < pr_dt <= now_dt:
            status = str(row.get("status") or "")
            is_landed = status in LANDED_STATUSES or bool(row.get("landedAt")) or (pr_num in train_landed)
            reason = None if is_landed else (train_reasons.get(pr_num) or _extract_reason(row))
            existing = prs.get(pr_num)
            if existing is None:
                prs[pr_num] = {"landed": is_landed, "reason": reason}
            else:
                existing["landed"] = existing["landed"] or is_landed
                if existing["landed"]:
                    existing["reason"] = None
                elif not existing["reason"] and reason:
                    existing["reason"] = reason

    for batch in batches.values():
        if not isinstance(batch, dict):
            continue
        b_dt = _parse_iso(batch.get("at") or batch.get("finishedAt"))
        if b_dt is not None and assign_cutoff < b_dt <= now_dt:
            for gid in batch.get("goals") or []:
                if isinstance(gid, str) and gid not in assigned_goal_ids:
                    assigned_goal_ids.add(gid)
                    assignments_1h += 1
        if b_dt is not None and landing_cutoff < b_dt <= now_dt:
            produced = batch.get("produced") or {}
            if isinstance(produced, dict):
                for gid, receipt in produced.items():
                    if isinstance(receipt, str) and receipt.startswith("pr:"):
                        try:
                            pr_num = int(receipt.split(":", 1)[1])
                        except ValueError:
                            continue
                        if pr_num > 0 and pr_num not in prs:
                            is_landed = pr_num in train_landed
                            prs[pr_num] = {"landed": is_landed, "reason": None if is_landed else train_reasons.get(pr_num)}

    total_prs = len(prs)
    landed_prs = sum(1 for item in prs.values() if item["landed"])

    unlanded_reasons: Counter[str] = Counter()
    for item in prs.values():
        if not item["landed"] and item["reason"]:
            unlanded_reasons[item["reason"]] += 1

    if total_prs < MIN_PR_SAMPLE:
        landing_rate_status = "insufficient_sample"
        landing_rate_pct: float | None = None
    else:
        landing_rate_pct = round((100.0 * landed_prs) / total_prs, 1)
        landing_rate_status = "below_threshold" if landing_rate_pct < LANDING_RATE_THRESHOLD_PCT else "ok"

    assignments_status = "below_threshold" if assignments_1h < ASSIGNMENTS_THRESHOLD else "ok"

    combined_reasons = unlanded_reasons if unlanded_reasons else reason_counts
    if combined_reasons:
        top_reason, top_count = min(combined_reasons.items(), key=lambda kv: (-kv[1], kv[0]))
    else:
        top_reason, top_count = "unknown", 0

    breach = (landing_rate_status == "below_threshold") or (assignments_status == "below_threshold")

    send_fn = notify or _default_notify
    notified_now = False
    cleared_now = False
    notification_body: str | None = None

    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+", encoding="utf-8") as lock_fh:
        fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
        prior = {}
        if state_path.exists():
            try:
                loaded = json.loads(state_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    prior = loaded
            except Exception:
                prior = {}

        was_active = bool(prior.get("active", False))
        was_notified = bool(prior.get("notified", False))

        if breach:
            rate_str = (
                f"{landing_rate_pct:.1f}% ({landed_prs}/{total_prs})"
                if landing_rate_pct is not None
                else f"insufficient sample ({total_prs}/{MIN_PR_SAMPLE})"
            )
            notification_body = (
                f"[FLEET-ROAD] Alert: 3h fleet PR landing rate={rate_str}, "
                f"1h assignments={assignments_1h} "
                f"(thresholds: >={LANDING_RATE_THRESHOLD_PCT:.0f}% / >={ASSIGNMENTS_THRESHOLD}); "
                f"top reason: {top_reason} ({top_count})"
            )
            if not was_active or not was_notified:
                notified_now = bool(send_fn(notification_body))
                persisted_notified = notified_now
            else:
                persisted_notified = True

            next_state = {
                "active": True,
                "notified": persisted_notified,
                "breachedAt": prior.get("breachedAt") or now_iso,
                "lastAt": now_iso,
                "lastStatus": "alert",
                "landingRateStatus": landing_rate_status,
                "assignmentsStatus": assignments_status,
                "landingRatePct": landing_rate_pct,
                "landedPrs": landed_prs,
                "totalPrs": total_prs,
                "assignments1h": assignments_1h,
                "topReason": top_reason,
                "topReasonCount": top_count,
                "lastNotification": notification_body if notified_now else prior.get("lastNotification"),
            }
            _write_json_atomic(state_path, next_state)
        else:
            if was_active:
                cleared_now = True
            next_state = {
                "active": False,
                "notified": False,
                "clearedAt": now_iso if cleared_now else prior.get("clearedAt"),
                "lastAt": now_iso,
                "lastStatus": "ok",
                "landingRateStatus": landing_rate_status,
                "assignmentsStatus": assignments_status,
                "landingRatePct": landing_rate_pct,
                "landedPrs": landed_prs,
                "totalPrs": total_prs,
                "assignments1h": assignments_1h,
                "topReason": top_reason if top_count > 0 else None,
            }
            _write_json_atomic(state_path, next_state)

    return {
        "at": now_iso,
        "status": "alert" if breach else "ok",
        "landingRateStatus": landing_rate_status,
        "assignmentsStatus": assignments_status,
        "landingRatePct": landing_rate_pct,
        "landedPrs": landed_prs,
        "totalPrs": total_prs,
        "assignments1h": assignments_1h,
        "topReason": top_reason,
        "topReasonCount": top_count,
        "active": breach,
        "notified": notified_now,
        "cleared": cleared_now,
        "notification": notification_body if notified_now else None,
    }


def main() -> int:
    state_root = Path(os.environ.get("ELANOUS_STATE_DIR") or (Path.home() / ".elanous"))
    now_env = os.environ.get("FLEET_ROAD_NOW")
    now_dt = _parse_iso(now_env) if now_env else None
    result = check_fleet_road(state_root, now=now_dt)
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
