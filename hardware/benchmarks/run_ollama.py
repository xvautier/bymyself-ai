#!/usr/bin/env python3
"""Run two synthetic Bymyself One workloads against a local Ollama model."""

import argparse
import http.client
import json
import sys
import time


FIXTURES = {
    "read-with-source": (
        "Answer from these records only. Record A14: Harbor workshop is on Wednesday, "
        "room Cedar. Record B92: Harbour ferry tickets open on Friday at 09:00. "
        "Which room hosts the Wednesday workshop? Reply as a JSON object with string keys "
        "room and source; source is the matching record identifier.",
        {"room": "Cedar", "source": "A14"},
    ),
    "reconcile-ledger": (
        "Reconcile the following paid invoices for the shop. A1 is a paid invoice for 41. "
        "A2 is an unpaid invoice for 99. A3 is a paid invoice for 26. Credit A4 for 5 "
        "against paid invoices. In whole currency units, what is the net paid total? "
        "Which invoice is unpaid? Return a JSON object with integer net_paid and string unpaid_id.",
        {"net_paid": 62, "unpaid_id": "A2"},
    ),
}


def generate(payload):
    connection = http.client.HTTPConnection("127.0.0.1", 11434, timeout=180)
    try:
        connection.request("POST", "/api/generate", body=json.dumps(payload),
                           headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError(f"local runtime returned HTTP {response.status}")
        for line in response:
            event = json.loads(line)
            if event.get("error"):
                raise ValueError(f"local runtime error: {event['error']}")
            yield event
    finally:
        connection.close()


def run_fixture(model, name, repetition, cold):
    prompt, expected = FIXTURES[name]
    started = time.perf_counter()
    first_token = None
    tokens = []
    last = {}
    try:
        for last in generate({"model": model, "prompt": prompt, "format": "json", "stream": True,
                              "keep_alive": 0 if cold else "10m",
                              "options": {"temperature": 0, "seed": 42, "num_predict": 256}}):
            token = last.get("response", "")
            if token and first_token is None:
                first_token = time.perf_counter() - started
            tokens.append(token)
        if not last.get("done"):
            raise ValueError("incomplete inference stream")
        answer = json.loads("".join(tokens))
        passed = (isinstance(answer, dict) and answer == expected
                  and all(type(answer[key]) is type(value) for key, value in expected.items()))
        error = None if passed else "answer differed from expected values or types"
    except (OSError, http.client.HTTPException, ValueError) as exc:
        passed, error = False, str(exc)

    duration = last.get("eval_duration", 0)
    count = last.get("eval_count", 0)
    return {
        "task": name,
        "repetition": repetition,
        "passed": passed,
        "error": error,
        "wall_seconds": round(time.perf_counter() - started, 3),
        "first_answer_token_seconds": None if first_token is None else round(first_token, 3),
        "output_tokens": count if duration else None,
        "runtime_output_tokens_per_second": round(count * 1e9 / duration, 3) if duration else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="a hash-verified, preinstalled local model tag")
    parser.add_argument("--repeat", type=int, default=3)
    parser.add_argument("--cold", action="store_true", help="unload the model between tasks")
    args = parser.parse_args()
    if args.repeat < 1:
        parser.error("--repeat must be at least one")
    if args.cold:
        try:
            events = list(generate({"model": args.model, "keep_alive": 0, "stream": False}))
            if not events or not events[-1].get("done"):
                raise ValueError("incomplete model unload response")
        except (OSError, http.client.HTTPException, ValueError) as exc:
            print(f"Could not unload the local model: {exc}", file=sys.stderr)
            return 1

    results = [run_fixture(args.model, name, repetition, args.cold)
               for repetition in range(1, args.repeat + 1) for name in FIXTURES]
    print(json.dumps({"model": args.model, "cold": args.cold, "results": results}, indent=2))
    return 0 if all(result["passed"] for result in results) else 1


if __name__ == "__main__":
    sys.exit(main())
