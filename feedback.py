"""
/feedback endpoint for MindGenie AI, and the learning that reads it.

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

A rating is stored with the answers the round was played with, because those
answers are the evidence that two characters were being confused. Learning from
them is described at `learn_from_feedback`.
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
        # The answers the round was played with. Added after the first version
        # of this table, so older rows keep NULL and simply teach nothing.
        columns = {row[1] for row in db.execute("PRAGMA table_info(feedback)")}
        if "answers" not in columns:
            db.execute("ALTER TABLE feedback ADD COLUMN answers TEXT")
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS learned_traits (
                character         TEXT NOT NULL,
                question_id       TEXT NOT NULL,
                weight            REAL NOT NULL,
                evidence_sessions INTEGER NOT NULL,
                updated_at        REAL NOT NULL,
                PRIMARY KEY (character, question_id)
            )
            """
        )
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS learned_corrections (
                guessed_character TEXT NOT NULL,
                actual_character  TEXT NOT NULL,
                sessions_seen     INTEGER NOT NULL,
                rounds_applied    INTEGER NOT NULL,
                updated_at        REAL NOT NULL,
                PRIMARY KEY (guessed_character, actual_character)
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


# --- LEARNING FROM FEEDBACK ---
#
# A single rating proves nothing: the same wrong pair can come from one person
# clicking twice, or from three people who all misread the question. So a
# correction is applied only once CORRECTION_SESSIONS_REQUIRED distinct sessions
# report the same (guessed -> actual) pair, and only to a character the engine
# can actually guess. Because that evidence is checked, adopting those answers
# outright is safe, and the engine will recognise the same answers next time.
#
# A correct rating is evidence of nothing except that the profile already
# worked, and nobody has verified it, so it moves the profile a little instead
# of rewriting it.
CORRECTION_SESSIONS_REQUIRED = 3
CORRECTION_STEP = 1.0    # three agreeing sessions: adopt their consensus
REINFORCE_STEP = 0.25    # one unverified correct rating: nudge, don't adopt

_roster = None


def set_character_roster(roster):
    """main.py registers its CHARACTERS table, so a correction naming a character
    the roster has never heard of teaches nothing and is left for review."""
    global _roster
    _roster = roster


def _learned_from(db) -> dict:
    learned = {}
    for character, question_id, weight in db.execute(
        "SELECT character, question_id, weight FROM learned_traits"
    ):
        learned.setdefault(character, {})[question_id] = weight
    return learned


def learned_traits() -> dict:
    """character -> {question_id: weight} for every trait feedback has moved.

    The engine merges this over its static profile when it builds a session's
    pool, which is how a correction reaches the next round. Any failure returns
    {}, so a missing or locked database leaves the game playable on the
    hand-written roster alone.
    """
    try:
        with closing(_connect()) as db:
            return _learned_from(db)
    except sqlite3.Error:
        log.exception("Could not read learned traits; using the static roster")
        return {}


def _session_answers(session_id: str) -> Optional[dict]:
    """The answers this session actually gave, straight from the server's own
    record — never from the request body."""
    session = _session_lookup(session_id) if _session_lookup else None
    if not session:
        return None
    clean = {}
    for question_id, weight in (session.get("answers") or {}).items():
        if isinstance(question_id, str) and isinstance(weight, (int, float)):
            clean[question_id] = min(1.0, max(0.0, float(weight)))
    return clean or None


def _move_towards(current: float, target: float, step: float) -> float:
    return round(min(1.0, max(0.0, current + (target - current) * step)), 3)


def _store_weights(db, character: str, targets: dict, evidence: int, learned: dict, step: float) -> None:
    profile = (_roster or {}).get(character) or {}
    now = time.time()
    for question_id, target in targets.items():
        current = learned.get(question_id, profile.get(question_id, 0.5))
        if abs(target - current) < 0.01:
            # The hand-written trait already says this. A learned row would be
            # noise, and the table should stay a list of disagreements.
            continue
        db.execute(
            "INSERT INTO learned_traits "
            "(character, question_id, weight, evidence_sessions, updated_at) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(character, question_id) DO UPDATE SET "
            "weight = excluded.weight, evidence_sessions = excluded.evidence_sessions, "
            "updated_at = excluded.updated_at",
            (character, question_id, _move_towards(current, target, step), evidence, now),
        )


def _reinforce(character: str, answers: dict) -> str:
    with closing(_connect()) as db:
        _store_weights(db, character, answers, 1, _learned_from(db).get(character, {}), REINFORCE_STEP)
        db.commit()
    return "reinforced"


def _apply_correction(guessed: str, actual: str) -> Optional[str]:
    """Adopt the players' answers for `actual` once enough sessions agree.

    Applied in rounds of CORRECTION_SESSIONS_REQUIRED: at three agreeing
    sessions the consensus is adopted, and at six, nine and so on it is adopted
    again from the wider evidence, so a wrong character keeps improving instead
    of being frozen by its first three critics.
    """
    with closing(_connect()) as db:
        rows = db.execute(
            "SELECT session_id, answers FROM feedback "
            "WHERE correct = 0 AND guessed_character = ? AND actual_character = ? "
            "AND answers IS NOT NULL ORDER BY created_at",
            (guessed, actual),
        ).fetchall()

        by_session = {}
        for session_id, blob in rows:
            try:
                answers = json.loads(blob) if blob else None
            except (TypeError, ValueError):
                answers = None
            if isinstance(answers, dict) and answers:
                by_session[session_id] = answers

        evidence = len(by_session)
        row = db.execute(
            "SELECT rounds_applied FROM learned_corrections "
            "WHERE guessed_character = ? AND actual_character = ?",
            (guessed, actual),
        ).fetchone()
        applied = row[0] if row else 0
        due = evidence // CORRECTION_SESSIONS_REQUIRED

        if due <= applied:
            # Not enough fresh evidence yet: record that the pair was seen, so
            # /feedback/health can show the count climbing.
            db.execute(
                "INSERT INTO learned_corrections "
                "(guessed_character, actual_character, sessions_seen, rounds_applied, updated_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(guessed_character, actual_character) DO UPDATE SET "
                "sessions_seen = excluded.sessions_seen, updated_at = excluded.updated_at",
                (guessed, actual, evidence, applied, time.time()),
            )
            db.commit()
            return None

        totals, counts = {}, {}
        for answers in by_session.values():
            for question_id, weight in answers.items():
                totals[question_id] = totals.get(question_id, 0.0) + weight
                counts[question_id] = counts.get(question_id, 0) + 1
        consensus = {q: totals[q] / counts[q] for q in totals}

        _store_weights(db, actual, consensus, evidence, _learned_from(db).get(actual, {}), CORRECTION_STEP)
        db.execute(
            "INSERT INTO learned_corrections "
            "(guessed_character, actual_character, sessions_seen, rounds_applied, updated_at) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(guessed_character, actual_character) DO UPDATE SET "
            "sessions_seen = excluded.sessions_seen, rounds_applied = excluded.rounds_applied, "
            "updated_at = excluded.updated_at",
            (guessed, actual, evidence, due, time.time()),
        )
        db.commit()

    log.info("Learned %r from %r on %d agreeing sessions", actual, guessed, evidence)
    return "corrected"


def learn_from_feedback(session_id: str, guessed: str, correct: bool, actual: Optional[str]):
    """Move the engine with what this rating says.

    Only the answers the server recorded for the session are used, and only the
    character the player says they meant is moved:

      - correct=True  -> nudge `guessed` towards this session's answers by
        REINFORCE_STEP. One unverified rating cannot rewrite a character.
      - correct=False with `actual` -> record the pair, and adopt the consensus
        of the answers once CORRECTION_SESSIONS_REQUIRED distinct sessions agree
        on the same (guessed -> actual) correction. A character outside the
        roster is left alone: there is nothing to move, and it is a roster gap
        rather than a trait error.

    Returns what happened ("reinforced", "corrected" or None) so a test or a log
    can tell the difference; the endpoint ignores it.
    """
    if _roster is None:
        return None
    answers = _session_answers(session_id)
    if not answers:
        # The round is gone (server restarted) or was never played here: the row
        # is still worth keeping, but there is no evidence to learn from.
        return None
    if correct:
        return _reinforce(guessed, answers)
    if not actual or actual == guessed or actual not in _roster:
        return None
    return _apply_correction(guessed, actual)


@router.post("/feedback")
def submit_feedback(body: FeedbackIn, request: Request):
    if _rate_limited(_client_key(request)):
        raise HTTPException(status_code=429, detail="Too many requests")

    session = _session_lookup(body.session_id) if _session_lookup else None
    if _session_lookup is not None and session is None:
        # Session expired (e.g. the server restarted) or never existed.
        raise HTTPException(status_code=404, detail="Unknown or expired session")

    # The engine's own guess is the anchor for a correction: a client cannot
    # invent a pair it never played, which is what makes "three sessions agree"
    # worth counting.
    recorded_guess = (session or {}).get("guess")
    if recorded_guess and recorded_guess != body.guessed_character:
        raise HTTPException(status_code=409, detail="guessed_character is not this session's guess")

    if body.actual_character and body.correct:
        raise HTTPException(status_code=422, detail="actual_character only applies to wrong guesses")

    answers_json = json.dumps(_session_answers(body.session_id) or {}, sort_keys=True)

    with closing(_connect()) as db:
        row = db.execute(
            "SELECT guessed_character, correct, actual_character FROM feedback WHERE session_id = ?",
            (body.session_id,),
        ).fetchone()

        if row is None:
            db.execute(
                "INSERT INTO feedback "
                "(session_id, guessed_character, correct, actual_character, created_at, answers) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    body.session_id,
                    body.guessed_character,
                    int(body.correct),
                    body.actual_character,
                    time.time(),
                    answers_json,
                ),
            )
        else:
            # One rating per session. A later call may only add the optional correction
            # to the same wrong rating, and only once.
            same_rating = row[0] == body.guessed_character and row[1] == int(body.correct)
            if not same_rating:
                raise HTTPException(status_code=409, detail="Session already rated")
            if body.actual_character and row[2] is None:
                db.execute(
                    "UPDATE feedback SET actual_character = ?, answers = ? WHERE session_id = ?",
                    (body.actual_character, answers_json, body.session_id),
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
        learned = db.execute("SELECT COUNT(*) FROM learned_traits").fetchone()[0]
        rounds = db.execute(
            "SELECT COALESCE(SUM(rounds_applied), 0) FROM learned_corrections"
        ).fetchone()[0]
    return {
        "path": str(DB_PATH),
        "durable": _durable(),
        "rows": total,
        "earliest": _iso(first),
        "latest": _iso(last),
        "learned_traits": learned,
        "correction_rounds": rounds,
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
            "SELECT session_id, guessed_character, correct, actual_character, created_at, answers "
            "FROM feedback ORDER BY created_at"
        ).fetchall()

    lines = []
    for session_id, guessed, correct, actual, created, answers in rows:
        try:
            parsed = json.loads(answers) if answers else None
        except (TypeError, ValueError):
            parsed = None
        lines.append(
            json.dumps(
                {
                    "session_id": session_id,
                    "guessed_character": guessed,
                    "correct": bool(correct),
                    "actual_character": actual,
                    "created_at": _iso(created),
                    "answers": parsed,
                },
                ensure_ascii=False,
            )
        )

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
