from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from scripts.export_champion_snapshot import export_checkpoint


def main() -> None:
    parser = argparse.ArgumentParser(description="Export a fair German Bridge checkpoint portfolio for TypeScript inference.")
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    selected_ids = sorted({str(row["checkpoint_id"]) for row in manifest.get("selection", [])})
    source_paths = {
        str(source["checkpoint_id"]): Path(source["checkpoint_path"])
        for source in manifest.get("sources", [])
    }
    source_inference = {
        str(source["checkpoint_id"]): normalize_inference_config(source.get("inference"))
        for source in manifest.get("sources", [])
    }
    missing = [checkpoint_id for checkpoint_id in selected_ids if checkpoint_id not in source_paths]
    if missing:
        raise ValueError(f"portfolio manifest is missing source paths for: {', '.join(missing)}")

    models = {}
    for checkpoint_id in selected_ids:
        model = export_checkpoint(source_paths[checkpoint_id])
        inference = source_inference.get(checkpoint_id)
        if inference:
            model["inference"] = inference
        models[checkpoint_id] = model
    exported: dict[str, Any] = {
        "checkpointId": manifest["portfolio_id"],
        "createdBy": manifest.get("created_by"),
        "trainingMode": manifest.get("training_mode"),
        "notes": manifest.get("notes", ""),
        "portfolio": {
            "selectorMetric": manifest.get("selector_metric"),
            "baselineCheckpointId": manifest.get("baseline_checkpoint_id"),
            "regularization": manifest.get("regularization"),
            "selection": [
                {
                    "playerCount": int(row["playerCount"]),
                    "tricksPerHand": int(row["tricksPerHand"]),
                    "checkpointId": str(row["checkpoint_id"]),
                }
                for row in manifest.get("selection", [])
            ],
            "models": models,
        },
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(exported, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({
        "checkpointId": exported["checkpointId"],
        "out": str(out),
        "models": len(models),
        "selections": len(exported["portfolio"]["selection"]),
        "bytes": out.stat().st_size,
    }, indent=2))


def normalize_inference_config(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    normalized: dict[str, Any] = {}
    policy_weight = value.get("policy_logit_weight", value.get("policyLogitWeight"))
    if policy_weight is not None:
        normalized["policyLogitWeight"] = float(policy_weight)
    bid_scoring = value.get("bid_scoring", value.get("bidScoring"))
    if bid_scoring is not None:
        normalized["bidScoring"] = str(bid_scoring)
    bid_aggression = value.get("bid_aggression", value.get("bidAggression"))
    if bid_aggression is not None:
        normalized["bidAggression"] = float(bid_aggression)
    return normalized


if __name__ == "__main__":
    main()
