"""OpsPilot Intelligence Engine: evidence-driven incident analysis.

Division of labour (enforced in code, see ``agents.py`` and ``llm.py``):

* A pretrained LLM (optional) PROPOSES hypotheses and strategies and WRITES explanations.
  It never sets a confidence, a simulation result or a decision, and everything it returns is
  validated against real evidence IDs, real services and an action allow-list.
* Deterministic Python (this package) COMPUTES evidence, confidence, blast radius, simulations,
  strategy scores and the abstention decision.
* Nothing here executes anything. Every outcome is a *prediction* from a model, labelled as such.
"""
__version__ = "1.0.0"
