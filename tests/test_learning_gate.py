"""Regression tests for the feedback learning gate.

    python -m unittest discover -s tests

Needs the engine's dependencies (fastapi, pydantic, uvicorn) because the gate
lives in feedback.py next to the endpoint. No server is started: the endpoint
function is called directly with the session table that main.py registers, so a
failure points at the rule rather than at HTTP.
"""

import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from types import SimpleNamespace

# feedback.py reads the database path when it is imported, so the path has to be
# set first. One file for the whole module; each test empties it.
_TMP = tempfile.mkdtemp(prefix="mg-learning-test-")
os.environ["FEEDBACK_DB_PATH"] = os.path.join(_TMP, "feedback.db")
os.environ.pop("FEEDBACK_EXPORT_TOKEN", None)

import feedback  # noqa: E402
import main  # noqa: E402  (registers the roster and the live session table)

# Deadpool's own profile says 1.0 for q2, q4 and q11, so these answers disagree
# with it and therefore teach something.
ANSWERS = {"q2": 0.0, "q4": 0.5, "q11": 0.0}
TARGET = "Deadpool"
WRONG_GUESS = "Michael Scott"


class FakeRequest:
    """Only what the rate limiter touches."""

    headers = {}
    client = SimpleNamespace(host="test")


def rate(session_id, guessed, actual=None, correct=False, answers=None):
    main.sessions[session_id] = {"answers": dict(answers or ANSWERS), "guess": guessed}
    return feedback.submit_feedback(
        feedback.FeedbackIn(
            session_id=session_id,
            guessed_character=guessed,
            correct=correct,
            actual_character=actual,
        ),
        FakeRequest(),
    )


def applied():
    with closing(sqlite3.connect(feedback.DB_PATH)) as db:
        return db.execute(
            "SELECT COUNT(*) FROM learned_corrections WHERE rounds_applied > 0"
        ).fetchone()[0]


def gaps():
    with closing(sqlite3.connect(feedback.DB_PATH)) as db:
        return {name: sessions for name, sessions in db.execute("SELECT name, sessions FROM roster_gaps")}


class LearningGate(unittest.TestCase):
    def setUp(self):
        with closing(sqlite3.connect(feedback.DB_PATH)) as db:
            for table in ("feedback", "learned_traits", "learned_corrections", "roster_gaps"):
                db.execute(f"DELETE FROM {table}")
            db.commit()
        feedback._hits.clear()
        main.sessions.clear()

    def test_two_sessions_learn_nothing(self):
        rate("s1", WRONG_GUESS, TARGET)
        rate("s2", WRONG_GUESS, TARGET)
        self.assertEqual(feedback.learned_traits(), {})
        self.assertEqual(applied(), 0)

    def test_third_agreeing_session_adopts_the_answers(self):
        for session in ("s1", "s2", "s3"):
            rate(session, WRONG_GUESS, TARGET)
        self.assertEqual(feedback.learned_traits()[TARGET], ANSWERS)
        self.assertEqual(applied(), 1)

    def test_later_evidence_for_the_same_pair_changes_nothing(self):
        for session in ("s1", "s2", "s3"):
            rate(session, WRONG_GUESS, TARGET)
        learned = feedback.learned_traits()
        other = {"q2": 1.0, "q4": 1.0, "q11": 1.0}
        for session in ("s4", "s5", "s6"):
            rate(session, WRONG_GUESS, TARGET, answers=other)
        self.assertEqual(feedback.learned_traits(), learned)
        self.assertEqual(applied(), 1)

    def test_name_outside_the_roster_is_counted_not_learned(self):
        rate("s1", WRONG_GUESS, "Robin")
        rate("s2", WRONG_GUESS, "Robin")
        self.assertEqual(feedback.learned_traits(), {})
        self.assertEqual(gaps(), {"Robin": 2})

    def test_case_variant_is_the_character_the_roster_knows(self):
        for session in ("s1", "s2", "s3"):
            rate(session, WRONG_GUESS, TARGET.lower())
        self.assertEqual(feedback.learned_traits()[TARGET], ANSWERS)
        self.assertEqual(gaps(), {})

    def test_a_correct_rating_moves_a_trait_a_quarter(self):
        answers = {"q1": 0.0, "q4": 0.0}
        rate("s1", "Batman", correct=True, answers=answers)
        learned = feedback.learned_traits()["Batman"]
        for question_id, answer in answers.items():
            static = main.CHARACTERS["Batman"][question_id]
            self.assertAlmostEqual(learned[question_id], static + (answer - static) * 0.25, places=3)

    def test_a_rating_for_another_sessions_guess_is_refused(self):
        main.sessions["s1"] = {"answers": dict(ANSWERS), "guess": "Batman"}
        with self.assertRaises(feedback.HTTPException) as raised:
            feedback.submit_feedback(
                feedback.FeedbackIn(session_id="s1", guessed_character="Yoda", correct=True),
                FakeRequest(),
            )
        self.assertEqual(raised.exception.status_code, 409)


if __name__ == "__main__":
    unittest.main()
