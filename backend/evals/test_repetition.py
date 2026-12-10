from app.orchestrator.repetition import find_loop

UNIT = "fractal hypergraph kinetic heuristic convergence stochastic parameter recursion topology "


def test_detects_word_loop_and_keeps_one_copy():
    intro = "Generating a random sequence of words to hit about 1,000 tokens:\n\nluminescence threshold vector "
    text = intro + UNIT * 60
    cut = find_loop(text)
    assert cut is not None
    kept = text[:cut]
    assert kept.startswith(intro)
    assert kept.count("hypergraph kinetic") <= 2


def test_ignores_normal_prose_and_short_text():
    prose = " ".join(f"Sentence {i} talks about topic {i * 7 % 13} in a different way." for i in range(200))
    assert find_loop(prose) is None
    assert find_loop(UNIT * 5) is None


def test_ignores_requested_simple_repeats():
    assert find_loop("hello\n" * 1000) is None
    assert find_loop("-" * 5000) is None
