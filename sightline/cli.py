"""Command-line entrypoints for SightLine synthetic pack generation and real GRID streaming analysis."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Optional

from sightline.grid_stream import default_data_dir, load_valid_series_index, read_series_file
from sightline.model import RoundRecord
from sightline.models import run_full_validation
from sightline.synthetic import write_synthetic_pack


def _parse_one_worker(task: tuple[str, dict[str, str], str]) -> tuple[str, list[RoundRecord], str]:
    feed_str, meta, supp_str = task
    feed_path = Path(feed_str)
    supp_path = Path(supp_str) if supp_str else None
    try:
        rounds = read_series_file(feed_path, series_meta=meta, supp_path=supp_path)
        return str(meta.get("series_id", "")), rounds, ""
    except Exception as exc:  # noqa: BLE001
        return str(meta.get("series_id", "")), [], str(exc)


def run_real_analysis(
    data_dir: Path,
    out_dir: Path,
    max_series: int = 0,
    workers: int = 0,
) -> dict[str, Any]:
    """Stream official Cloud9 x GRID VALORANT series and write aggregate validation metrics."""
    t0 = time.perf_counter()
    index = load_valid_series_index(data_dir)
    if max_series > 0:
        index = index[:max_series]

    tasks: list[tuple[str, dict[str, str], str]] = []
    for row in index:
        rel_feed = row.get("file", "")
        if not rel_feed:
            continue
        feed_path = data_dir / rel_feed
        if not feed_path.exists():
            continue
        rel_supp = row.get("ability_supplement", "")
        supp_path = (data_dir / rel_supp) if rel_supp else None
        tasks.append((
            str(feed_path),
            row,
            str(supp_path) if (supp_path and supp_path.exists()) else "",
        ))

    n_workers = workers if workers > 0 else max(1, min(os.cpu_count() or 2, 6))
    all_rounds: list[RoundRecord] = []
    parse_errors = 0

    if n_workers == 1 or len(tasks) <= 4:
        for task in tasks:
            _, rnds, err = _parse_one_worker(task)
            if err:
                parse_errors += 1
            else:
                all_rounds.extend(rnds)
    else:
        with ProcessPoolExecutor(max_workers=n_workers) as pool:
            futures = [pool.submit(_parse_one_worker, task) for task in tasks]
            for fut in as_completed(futures):
                _, rnds, err = fut.result()
                if err:
                    parse_errors += 1
                else:
                    all_rounds.extend(rnds)

    summary = run_full_validation(all_rounds)
    summary["runtime"] = {
        "series_attempted": len(tasks),
        "parse_errors": parse_errors,
        "elapsed_sec": round(time.perf_counter() - t0, 2),
        "workers": n_workers,
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "real_validation_summary.json"
    out_file.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


def main(argv: Optional[list[str]] = None) -> int:
    """CLI entrypoint for `python -m sightline`."""
    parser = argparse.ArgumentParser(
        prog="sightline",
        description="SightLine deterministic VALORANT Operator profiler and 3D utility ballistics CLI",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_demo = sub.add_parser("demo", help="Generate license-safe synthetic pro tour JSON for web UI")
    p_demo.add_argument(
        "--out",
        default="web/public/data/synthetic/tour_pack.json",
        help="Output JSON path for synthetic tour pack",
    )
    p_demo.add_argument("--seed", type=int, default=202609, help="Deterministic RNG seed")

    p_real = sub.add_parser("analyze", help="Stream official GRID .jsonl.zst feeds and validate held-out models")
    p_real.add_argument(
        "--data-dir",
        default=str(default_data_dir()),
        help="Path to sibling stl-hackathon-2026-grid-starter clone",
    )
    p_real.add_argument("--out", default="out/real", help="Git-ignored directory for aggregate JSON output")
    p_real.add_argument("--max-series", type=int, default=0, help="Optional cap on series count (0 = all valid)")
    p_real.add_argument("--workers", type=int, default=0, help="Parallel worker count (0 = auto)")

    args = parser.parse_args(argv)
    if args.cmd == "demo":
        pack = write_synthetic_pack(Path(args.out), seed=args.seed)
        print(
            f"Wrote synthetic pack to {args.out}: "
            f"arenas={len(pack['arenas'])} teams={len(pack['teams'])} profiles={len(pack['profiles'])}"
        )
        return 0

    if args.cmd == "analyze":
        summary = run_real_analysis(
            data_dir=Path(args.data_dir),
            out_dir=Path(args.out),
            max_series=args.max_series,
            workers=args.workers,
        )
        cov = summary["coverage"]
        val = summary["op_forecast_validation"]
        haz = summary["hazard_reduction"]
        print(
            f"Analyzed {cov['valid_series']} valid series ({cov['total_rounds']} rounds, "
            f"{summary['runtime']['parse_errors']} errors) in {summary['runtime']['elapsed_sec']}s | "
            f"Held-out Brier: {val['held_out_brier_model']} vs Naive {val['held_out_brier_naive_4700']} "
            f"(AUC {val['held_out_auc_model']}) | Dry FB {haz['dry_peek_fb_rate']} vs Occluded {haz['occluded_fb_rate']}"
        )
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
