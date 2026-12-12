#!/usr/bin/env python3
"""Stage 17: fix the v13-era dashboard boot TDZ bug + remove the debug trap."""
p = "/home/z/my-project/download/personal-automation-hub/src/dashboard-html.js"
s = open(p).read()

def rep(old, new, what):
    global s
    assert old in s and s.count(old) == 1, f"BAD ANCHOR: {what}"
    s = s.replace(old, new)
    print(f"  ok: {what}")

TRAP = '''<script>
"use strict";
// STAGE17-DEBUG (temporary): boot error trap
window.__bootErrors = [];
window.addEventListener("error", function(e){ window.__bootErrors.push(String(e.message) + " @" + e.lineno + ":" + e.colno + " " + String(e.filename||"").slice(-40)); });
const SECTIONS = ['''
CLEAN = '''<script>
"use strict";
const SECTIONS = ['''
rep(TRAP, CLEAN, "debug trap removed")

rep('''const bottomnav = document.getElementById("bottomnav");''',
'''// navBadgeCount must be declared before the more-sheet builder below
// (it runs at boot, top-level — a TDZ access here killed the whole
// dashboard script since v13; found by the Stage 17 browser E2E).
let navBadgeCount = 0;
const bottomnav = document.getElementById("bottomnav");''',
    "navBadgeCount declared before first use")

rep('''moresh.addEventListener("click", event => { if (event.target === moresh) closeMoreSheet(); });

let navBadgeCount = 0;
async function refreshNavBadge(){''',
'''moresh.addEventListener("click", event => { if (event.target === moresh) closeMoreSheet(); });

async function refreshNavBadge(){''',
    "duplicate declaration removed")

open(p, "w").write(s)
print("BOOT BUG FIXED")
