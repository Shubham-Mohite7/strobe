#!/usr/bin/env bash
set -euo pipefail

tests_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

for tool in iverilog vvp; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Error: %s is required to run the Verilog test suite.\n' "$tool" >&2
    exit 1
  fi
done

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

test_count=0
for bench in "$tests_dir"/*/tb.v; do
  [[ -f "$bench" ]] || continue
  test_dir="$(dirname -- "$bench")"
  test_name="$(basename -- "$test_dir")"
  source_count=0

  for source in "$test_dir"/*.v; do
    [[ -f "$source" && "$source" != "$bench" ]] && ((source_count += 1))
  done

  if ((source_count == 0)); then
    printf 'Error: no Verilog module source found beside %s\n' "$bench" >&2
    exit 1
  fi

  printf 'Running %s...\n' "$test_name"
  iverilog -g2012 -s tb -o "$tmp_dir/$test_name.vvp" "$test_dir"/*.v
  vvp "$tmp_dir/$test_name.vvp"
  ((test_count += 1))
done

if ((test_count == 0)); then
  printf 'Error: no testbenches found under %s\n' "$tests_dir" >&2
  exit 1
fi

printf 'All %d Verilog testbenches passed.\n' "$test_count"
