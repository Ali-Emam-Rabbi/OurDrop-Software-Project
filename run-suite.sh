#!/bin/bash
# Core regression suite (excludes stress40/hunt40/hunt40b/idle/update-compare)
cd "$(dirname "$0")"
# Inside the source zip this folder IS OurDrop-Software-Project-65;
# tests address it by that name, so link it to itself for the run.
if [ ! -d OurDrop-Software-Project-65 ] && [ -d ourdrop-app ]; then
  ln -s . OurDrop-Software-Project-65
  trap 'rm -f OurDrop-Software-Project-65' EXIT
fi
pass=0; fail=0; failed_files=""
for t in step1-lanip step2-server step2b-downloadmanager step3-pcpc regression-v63 dup-peer-fix qa-fixes qa2-fixes qa3-fixes security-fixes final-stress20; do
  out=$(timeout 300 node tests/$t.mjs 2>&1); code=$?; rm -rf /tmp/od64-* /tmp/odidle-* 2>/dev/null
  p=$(printf '%s\n' "$out" | grep -c '^PASS' || true)
  f=$(printf '%s\n' "$out" | grep -c '^FAIL' || true)
  pass=$((pass+p)); fail=$((fail+f))
  echo "$t: PASS=$p FAIL=$f exit=$code"
  if [ "$code" != "0" ] || [ "$f" != "0" ]; then failed_files="$failed_files $t"; printf '%s\n' "$out" | grep -E '^FAIL|Error' | head -20; fi
done
echo "TOTAL PASS=$pass FAIL=$fail failed_files:$failed_files"
[ "$fail" = "0" ] && [ -z "$failed_files" ]
