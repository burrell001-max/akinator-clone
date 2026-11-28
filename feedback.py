"""
/feedback endpoint for MindGenie AI.

Wire it into your FastAPI app with:

    from feedback import router as feedback_router
    app.include_router(feedback_router)

Request body (sent by index.html after the player rates a guess):

    {
      "session_id": "abc123",
      "guessed_character": "Batman",
      "correct": false,
      "actual_character": "Robin"      # optional, only on wrong guesses
    }

Rows live in SQLite, and where that file sits decides whether they survive:

    FEEDBACK_DB_PATH        where to keep feedback.db. Unset, the code uses
                            /var/data/feedback.db when that directory exists
                            (a Render persistent disk) and otherwise the app's
                            own directory, which Render wipes on every deploy
                            and every spin-down.
    FEEDBACK_EXPORT_TOKEN   shared secret for GET /feedback/health and
                            GET /feedback/export. While it is unset both routes
                            answer 404, so an unconfigured deployment exposes
                            nothing.

Export before changing anything else:

    curl -sS -H "X-Export-Token: $FEEDBACK_EXPORT_TOKEN" \
         https://akinator-clone-0uf6.onrender.com/feedback/export \
         -o feedback-$(date +%F).jsonl

`tools/feedback/export.py` does the same against a local copy of the file.
"""

import json
import logging
import os
import re
import secrets
import sqlite3
import time
from collections import defaultdict, deque
from contextlib import closing
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

log = logging.getLogger("feedback")

APP_DIR = Path(__file__).resolve().parent
# Render's documented mount point for a persistent disk. Anything the app writes
# outside such a mount is lost when the service restarts.
RENDER_DISK = Path("/var/data")


def _resolve_db_path() -> Path:
    """Explicit setting first, then a Render disk if one is mounted, then the
    app directory — which is a last resort, not a sensible default."""
    explicit = os.environ.get("FEEDBACK_DB_PATH", "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    if RENDER_DISK.is_dir():
        return RENDER_DISK / "feedback.db"
    return APP_DIR / "feedback.db"


DB_PATH = _resolve_db_path()


def _durable(path: Path = DB_PATH) -> bool:
    """Whether the file is on a filesystem other than the one holding the code.

    That is the whole test: Render mounts a disk as a separate filesystem, so a
    database on a mount reports True and one inside the deploy directory reports
    False. It needs to know nothing about the mount point, and it costs one
    stat.
    """
    try:
        return path.parent.stat().st_dev != APP_DIR.stat().st_dev
    except OSError:
        return False


# Light abuse protection: max N writes per client per window (in-memory, per process).
RATE_LIMIT = 30
RATE_WINDOW_SECONDS = 600

router = APIRouter()

_session_lookup = None


def set_session_lookup(fn):
    """main.py registers a function sid -> session dict (or None) so feedback can only be
    recorded for sessions the server actually served."""
    global _session_lookup
    _session_lookup = fn
_hits = defaultdict(deque)

_SESSION_RE = re.compile(r"^[A-Za-z0-9_\-]{1,64}$")
# Letters (any language), digits, spaces and common name punctuation only.
_NAME_RE = re.compile(r"^[\w .,'&:!\-()]{1,80}$", re.UNICODE)


class FeedbackIn(BaseModel):
    session_id: str
    guessed_character: str = Field(min_length=1, max_length=80)
    correct: bool
    actual_character: Optional[str] = Field(default=None, max_length=60)

    @field_validator("session_id")
    @classmethod
    def _check_session(cls, v):
        if not _SESSION_RE.match(v):
            raise ValueError("invalid session_id")
        return v

    @field_validator("guessed_character", "actual_character")
    @classmethod
    def _check_name(cls, v):
        if v is None:
            return v
        v = " ".join(v.split())
        if not _NAME_RE.match(v):
            raise ValueError("invalid character name")
        return v


def _connect() -> sqlite3.Connection:
    """One connection per request. WAL keeps the export from blocking a rating,
    and synchronous=FULL because a correction is worth more than the few
    milliseconds it costs."""
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, timeout=30)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=FULL")
    return db


def _init_db():
    with closing(_connect()) as db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS feedback (
                session_id        TEXT PRIMARY KEY,
                guessed_character TEXT NOT NULL,
                correct           INTEGER NOT NULL,
                actual_character  TEXT,
                created_at        REAL NOT NULL
            )
            """
        )
        db.commit()


try:
    _init_db()
except Exception:  # a broken database must not take the guessing game down
    log.exception(
        "Could not open the feedback database at %s; ratings will not be stored", DB_PATH
    )

if not _durable():
    log.warning(
        "Feedback database is at %s, on the same filesystem as the code. On Render "
        "that file is wiped by every deploy and every spin-down: attach a persistent "
        "disk and set FEEDBACK_DB_PATH to a path on it.",
        DB_PATH,
    )

EXPORT_TOKEN = os.environ.get("FEEDBACK_EXPORT_TOKEN", "").strip()


def _require_export_token(request: Request) -> None:
    """Both read routes are closed unless a token is configured.

    No token set means the route does not exist as far as a caller can tell,
    which is safer than an empty-string comparison; a configured token that does
    not match is a plain 403, because by then the operator is the one asking.
    """
    if not EXPORT_TOKEN:
        raise HTTPException(status_code=404, detail="Not found")
    supplied = request.headers.get("x-export-token", "")
    if not secrets.compare_digest(supplied, EXPORT_TOKEN):
        raise HTTPException(status_code=403, detail="Forbidden")


def _iso(ts: Optional[float]) -> Optional[str]:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat() if ts else None


def _client_key(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _rate_limited(key: str) -> bool:
    now = time.time()
    q = _hits[key]
    while q and now - q[0] > RATE_WINDOW_SECONDS:
        q.popleft()
    if len(q) >= RATE_LIMIT:
        return True
    q.append(now)
    return False


def learn_from_feedback(session_id: str, guessed: str, correct: bool, actual: Optional[str]):
    """
    HOOK: this is where feedback should change the Genie's behaviour.

    Storing a row does NOT make the Genie learn by itself. To make the
    "learns from feedback" claim true, use the session's recorded answers
    (look them up server-side by session_id, never trust the client) and
    nudge the trait weights of the confirmed character.

    Recommended, poisoning-resistant rule:
      - correct=True  -> reinforce `guessed` with this session's answers.
      - correct=False and `actual` given -> do NOT apply immediately. Apply
        only once at least 3 distinct sessions report the same
        (guessed -> actual) correction, and `actual` is a character that
        already exists in your roster (or goes to a review queue).
    """
    return None


@router.post("/feedback")
def submit_feedback(body: FeedbackIn, request: Request):
    if _rate_limited(_client_key(request)):
        raise HTTPException(status_code=429, detail="Too many requests")

    if _session_lookup is not None and _session_lookup(body.session_id) is None:
        # Session expired (e.g. the server restarted) or never existed.
        raise HTTPException(status_code=404, detail="Unknown or expired session")

    if body.actual_character and body.correct:
        raise HTTPException(status_code=422, detail="actual_character only applies to wrong guesses")

    with closing(_connect()) as db:
        row = db.execute(
            "SELECT guessed_character, correct, actual_character FROM feedback WHERE session_id = ?",
            (body.session_id,),
        ).fetchone()

        if row is None:
            db.execute(
                "INSERT INTO feedback (session_id, guessed_character, correct, actual_character, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (body.session_id, body.guessed_character, int(body.correct), body.actual_character, time.time()),
            )
        else:
            # One rating per session. A later call may only add the optional correction
            # to the same wrong rating, and only once.
            same_rating = row[0] == body.guessed_character and row[1] == int(body.correct)
            if not same_rating:
                raise HTTPException(status_code=409, detail="Session already rated")
            if body.actual_character and row[2] is None:
                db.execute(
                    "UPDATE feedback SET actual_character = ? WHERE session_id = ?",
                    (body.actual_character, body.session_id),
                )
        db.commit()

    learn_from_feedback(body.session_id, body.guessed_character, body.correct, body.actual_character)
    return {"status": "ok"}


@router.get("/feedback/health")
def feedback_health(request: Request):
    """What the running process is actually writing to, and how much is there.

    This is the answer to "where does the database live" that cannot be read out
    of the repository, because the path comes from the host's environment.
    """
    _require_export_token(request)
    with closing(_connect()) as db:
        total, first, last = db.execute(
            "SELECT COUNT(*), MIN(created_at), MAX(created_at) FROM feedback"
        ).fetchone()
    return {
        "path": str(DB_PATH),
        "durable": _durable(),
        "rows": total,
        "earliest": _iso(first),
        "latest": _iso(last),
    }


@router.get("/feedback/export")
def feedback_export(request: Request):
    """Every stored rating as JSON Lines, one object per line.

    NDJSON rather than a JSON array so a truncated download still parses up to
    the last complete line, and so the file can be appended to with `>>`.
    """
    _require_export_token(request)
    with closing(_connect()) as db:
        rows = db.execute(
            "SELECT session_id, guessed_character, correct, actual_character, created_at "
            "FROM feedback ORDER BY created_at"
        ).fetchall()

    lines = [
        json.dumps(
            {
                "session_id": session_id,
                "guessed_character": guessed,
                "correct": bool(correct),
                "actual_character": actual,
                "created_at": _iso(created),
            },
            ensure_ascii=False,
        )
        for session_id, guessed, correct, actual, created in rows
    ]

    return Response(
        content="\n".join(lines) + ("\n" if lines else ""),
        media_type="application/x-ndjson",
        headers={
            "Content-Disposition": f'attachment; filename="feedback-{date.today().isoformat()}.jsonl"',
            "X-Feedback-Path": str(DB_PATH),
            "X-Feedback-Durable": "true" if _durable() else "false",
            "X-Feedback-Rows": str(len(rows)),
            "Cache-Control": "no-store",
        },
    )
