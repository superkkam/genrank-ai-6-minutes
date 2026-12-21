"""합의 등급 규칙 단위 테스트: python3 -m unittest discover -s tests"""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.consensus import consensus_of, grade_of, rank_delta, sort_key  # noqa: E402


def cells(*mentions):
    """mentions 목록으로 6서비스 cells를 만든다 (trials는 모두 32)."""
    return [
        {"model_id": f"m{i}", "trials": 32, "mentions": m}
        for i, m in enumerate(mentions)
    ]


class GradeOfTest(unittest.TestCase):
    def test_six_of_six_is_unanimous(self):
        self.assertEqual(grade_of(6, 6), "unanimous")

    def test_five_and_four_of_six_are_majority(self):
        self.assertEqual(grade_of(5, 6), "majority")
        self.assertEqual(grade_of(4, 6), "majority")

    def test_three_and_two_of_six_are_split(self):
        self.assertEqual(grade_of(3, 6), "split")
        self.assertEqual(grade_of(2, 6), "split")

    def test_one_of_six_is_minority(self):
        self.assertEqual(grade_of(1, 6), "minority")

    def test_zero_is_none(self):
        self.assertEqual(grade_of(0, 6), "none")

    def test_ratio_rule_adapts_to_panel_size(self):
        self.assertEqual(grade_of(3, 3), "unanimous")
        self.assertEqual(grade_of(2, 3), "majority")
        self.assertEqual(grade_of(1, 3), "minority")
        self.assertEqual(grade_of(4, 5), "majority")
        self.assertEqual(grade_of(2, 4), "split")

    def test_empty_panel_is_none(self):
        self.assertEqual(grade_of(0, 0), "none")


class ConsensusOfTest(unittest.TestCase):
    def test_unanimous_counts(self):
        c = consensus_of(cells(5, 4, 4, 6, 5, 7))
        self.assertEqual(c["grade"], "unanimous")
        self.assertEqual(c["label"], "만장일치")
        self.assertEqual(c["symbol"], "★")
        self.assertEqual(c["surfaces_mentioning"], 6)
        self.assertEqual(c["surfaces_total"], 6)
        self.assertEqual(c["mentions_total"], 31)
        self.assertEqual(c["trials_total"], 192)

    def test_majority_ignores_zero_mentions(self):
        c = consensus_of(cells(6, 0, 3, 10, 6, 0))
        self.assertEqual(c["grade"], "majority")
        self.assertEqual(c["surfaces_mentioning"], 4)
        self.assertEqual(c["mentions_total"], 25)

    def test_split(self):
        c = consensus_of(cells(2, 0, 0, 1, 0, 0))
        self.assertEqual(c["grade"], "split")
        self.assertEqual(c["surfaces_mentioning"], 2)

    def test_minority(self):
        c = consensus_of(cells(0, 0, 0, 0, 0, 1))
        self.assertEqual(c["grade"], "minority")
        self.assertEqual(c["symbol"], "○")

    def test_none_when_nobody_mentions(self):
        c = consensus_of(cells(0, 0, 0, 0, 0, 0))
        self.assertEqual(c["grade"], "none")
        self.assertEqual(c["surfaces_mentioning"], 0)

    def test_none_with_empty_cells(self):
        self.assertEqual(consensus_of([])["grade"], "none")
        self.assertEqual(consensus_of(None)["grade"], "none")

    def test_missing_mentions_treated_as_zero(self):
        c = consensus_of([{"model_id": "a", "trials": 4}, {"model_id": "b", "trials": 4, "mentions": 1}])
        self.assertEqual(c["surfaces_mentioning"], 1)
        self.assertEqual(c["grade"], "minority")


class RankDeltaTest(unittest.TestCase):
    def test_rise_is_positive(self):
        self.assertEqual(rank_delta(1, 2), 1)
        self.assertEqual(rank_delta(5, 9), 4)

    def test_fall_is_negative(self):
        self.assertEqual(rank_delta(4, 1), -3)

    def test_same_is_zero(self):
        self.assertEqual(rank_delta(3, 3), 0)

    def test_new_is_none(self):
        self.assertIsNone(rank_delta(7, None))
        self.assertIsNone(rank_delta(None, 3))


class SortKeyTest(unittest.TestCase):
    def test_unanimous_first_then_mentions_then_rank(self):
        rows = [
            {"rank": 1, "cells": cells(5, 4, 4, 6, 5, 7)},   # unanimous, 31
            {"rank": 3, "cells": cells(6, 5, 4, 3, 2, 1)},   # unanimous, 21
            {"rank": 2, "cells": cells(6, 0, 3, 10, 6, 0)},  # majority, 25
        ]
        rows.sort(key=sort_key)
        self.assertEqual([r["rank"] for r in rows], [1, 3, 2])


if __name__ == "__main__":
    unittest.main()
