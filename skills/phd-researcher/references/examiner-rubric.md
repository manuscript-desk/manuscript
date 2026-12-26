# Doctoral Examiner Rubric

Apply these six checks when critiquing a thesis chapter, section or experiment plan.

## 1. Research question and falsifiability

- Is the claim specific enough that an experiment could prove it wrong?
- Are baselines genuinely competitive and tuned under the same compute and preprocessing budget?

## 2. Experimental validity and leakage

- Are training, validation and test partitions strictly disjoint by independent group, batch or subject?
- Could site, instrument, sampling rate, duration or annotation protocol explain the performance difference?
- Are hyperparameters chosen strictly on validation folds without peeking at the test set?

## 3. Statistical rigour

- Are results reported across multiple seeds or folds with explicit uncertainty intervals (SD, IQR or 95% CI)?
- Are task-relevant operating points reported alongside summary metrics such as AUROC or mean error?
- Are multiple comparisons corrected (for example Benjamini-Hochberg) where several models or subgroups are tested?

## 4. Practical relevance and constraints

- Do latency, memory, energy, throughput and hardware constraints match the stated deployment setting?
- Are failure modes and error cases analysed concretely rather than hidden behind aggregate averages?

## 5. Literature grounding

- Does every comparative claim cite a real, checked source in `references/library.bib`?
- Are competing methods represented accurately under their actual evaluation protocols?

## 6. Thesis coherence

- Does each section advance the chapter's argument and connect cleanly to the Experiment Map?
- Are open `To do` items, figures and prose consistent with `thesis/main.tex`?
