"""Copy the stored ratings out of the feedback database as JSON Lines.

    python tools/feedback/export.py
    python tools/feedback/export.py --db /path/to/feedback.db --out /path/to/dir
    python tools/feedback/export.py --print

Defaults: the database path is resolved the way `feedback.py` resolves it
(FEEDBACK_DB_PATH, then /var/data/feedback.db when that disk is mounted, then
feedback.db beside the app), and the file lands in data/feedback/ as
feedback-YYYY-MM-DD.jsonl.

Standard library only, on purpose. It has to run in a Render dashboard shell on
a service whose dependencies may not be importable, and on a laptop that does
not have FastAPI installed. Running it changes nothing: the connection is
read-only, so an export can never rewrite or create the database.

The layout of each line matches GET /feedback/export, so an export taken over
HTTP and one taken from the file can be concatenated and read by the same code.
"""

import argparse
import json
import os
import sqlite3
import sys
from datetime import date, datetime, timezone
from pathlib import Path

# tools/feedback/export.py -> the app directory
APP_DIR = Path(__file__).resolve().parents[2]
RENDER_DISK = Path("/var/data")


def resolve_db_path(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    from_env = os.environ.get("FEEDBACK_DB_PATH", "").strip()
    if from_env:
        return Path(from_env).expanduser().resolve()
    if (RENDER_DISK / "feedback.db").exists():
        return RENDER_DISK / "feedback.db"
    return APP_DIR / "feedback.db"


def read_rows(path: Path):
    """Read-only, and tolerant of a WAL-mode database copied without its -wal
    file: if the shared-memory sidecar cannot be created, fall back to a normal
    connection, which still only reads."""
    query = (
        "SELECT session_id, guessed_character, correct, actual_character, created_at "
        "FROM feedback ORDER BY created_at"
    )
    try:
        db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        rows = db.execute(query).fetchall()
    except sqlite3.OperationalError:
        db = sqlite3.connect(path)
        rows = db.execute(query).fetchall()
    with db:
        return rows


def render(rows) -> str:
    lines = []
    for session_id, guessed, correct, actual, created in rows:
        lines.append(
            json.dumps(
                {
                    "session_id": session_id,
                    "guessed_character": guessed,
                    "correct": bool(correct),
                    "actual_character": actual,
                    "created_at": datetime.fromtimestamp(created, timezone.utc).isoformat()
                    if created
                    else None,
                },
                ensure_ascii=False,
            )
        )
    return "\n".join(lines) + ("\n" if lines else "")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Export MindGenie AI feedback rows as JSONL.")
    parser.add_argument("--db", help="path to feedback.db (default: resolved like the app)")
    parser.add_argument("--out", default=str(APP_DIR / "data" / "feedback"), help="output directory")
    parser.add_argument("--print", dest="to_stdout", action="store_true", help="write to stdout instead of a file")
    args = parser.parse_args(argv)

    path = resolve_db_path(args.db)
    if not path.exists():
        print(f"No database at {path} — nothing has been stored there yet.", file=sys.stderr)
        return 1

    try:
        rows = read_rows(path)
    except sqlite3.DatabaseError as error:
        print(f"Could not read {path}: {error}", file=sys.stderr)
        return 1

    text = render(rows)
    if args.to_stdout:
        sys.stdout.write(text)
        print(f"{len(rows)} row(s) from {path}", file=sys.stderr)
        return 0

    out_dir = Path(args.out).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / f"feedback-{date.today().isoformat()}.jsonl"
    with open(out_file, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    print(f"{len(rows)} row(s) from {path} -> {out_file}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
