"""Evaluate binary deviation flags on the time-separated fictional fixture split."""

from statistics import median
from time import perf_counter_ns

from app.intelligence.anomaly import evaluate_anomaly
from tests.silentsense_fixtures import scenarios


def main():
    hits = false = misses = 0
    timings = []
    for case in scenarios("evaluation"):
        start = perf_counter_ns()
        result = evaluate_anomaly(case.request, case.totals)
        timings.append((perf_counter_ns() - start) / 1_000_000)
        predicted, expected = bool(result.flags), bool(case.expected_flags)
        hits += predicted and expected
        false += predicted and not expected
        misses += expected and not predicted
    precision = hits / max(1, hits + false)
    recall = hits / max(1, hits + misses)
    f1 = 2 * hits / max(1, 2 * hits + false + misses)
    print(f"{len(timings)} fictional cases, {hits} true positives, {false} false positives, "
          f"{misses} missed flags")
    print(f"Precision {precision:.3f}, recall {recall:.3f}, F1 {f1:.3f}, "
          f"median local evaluation {median(timings):.3f} ms")


if __name__ == "__main__":
    main()
