"""Copy planned workouts from the planner's secret gist to one Notion page, for the Fitness app.

Secrets (Settings -> Secrets and variables -> Actions):
  GIST_TOKEN, GIST_ID  - already used by fetch_rota.py (read only here)
  NOTION_TOKEN         - Notion connection with "Update content", shared with the Planner sync page only
  NOTION_PLAN_PAGE     - ID of that page
Sends workout date, type, time of day and label only: no leave, rota or notes.
This repo's logs are public, so only a count is printed.
"""
import json, os, re, sys, urllib.error, urllib.request
from datetime import datetime, timedelta, timezone

PAST, AHEAD = 14, 28


def need(k):
    v = os.environ.get(k, "").strip()
    if not v:
        sys.exit(f"Missing secret {k}")
    return v


def call(method, url, headers, body=None):
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"Content-Type": "application/json", "User-Agent": "leave-planner-sync", **headers})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} failed: HTTP {e.code}")   # never print the reply: logs are public


def plan_text(state, today):
    """2026-12-28,motion,pre,07:00 CrossFit; ... in date order"""
    lo, hi = (today - timedelta(PAST)).isoformat(), (today + timedelta(AHEAD)).isoformat()
    out = []
    for d in sorted(state.get("workouts") or {}):
        if not (re.fullmatch(r"\d{4}-\d\d-\d\d", d) and lo <= d <= hi):
            continue
        items = state["workouts"][d]
        if isinstance(items, str):
            items = [{"t": "other", "w": "", "n": items}] if items else []
        for x in items or []:
            t, w = (re.sub(r"[^a-z]", "", str(x.get(k) or "")) for k in ("t", "w"))
            n = re.sub(r"[^\w :/&().,'’+-]", " ", str(x.get("n") or "")).strip()[:60]
            out.append(f"{d},{t or 'other'},{w},{n}")
    return ";".join(out)


def chunks(s, n=1900):
    return [s[i:i + n] for i in range(0, len(s), n)][:90]


def main():
    g = call("GET", f"https://api.github.com/gists/{need('GIST_ID')}",
             {"Authorization": f"Bearer {need('GIST_TOKEN')}", "Accept": "application/vnd.github+json"})
    f = (g.get("files") or {}).get("leave-planner.json") or {}
    if f.get("truncated") or not f.get("content"):
        sys.exit("Planner data missing or too large, so nothing was sent.")
    now = datetime.now(timezone.utc)
    body = plan_text(json.loads(f["content"]), now.date())
    text = f"T:{now:%Y-%m-%dT%H:%MZ};" + body
    call("PATCH", f"https://api.notion.com/v1/pages/{need('NOTION_PLAN_PAGE')}",
         {"Authorization": f"Bearer {need('NOTION_TOKEN')}", "Notion-Version": "2022-06-28"},
         {"properties": {"Planner": {"rich_text": [{"text": {"content": c}} for c in chunks(text)]}}})
    print(f"Sent {len(body.split(';')) if body else 0} planned workouts to Notion.")


if __name__ == "__main__":
    main()
